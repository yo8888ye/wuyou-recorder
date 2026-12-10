// Self-signed TLS material for the phone-link server.
//
// The phone page has to be served over HTTPS: `getUserMedia` (camera + mic) is
// gated on a secure context, and `http://192.168.x.x` is not one. There is no
// public CA we can get a certificate from for a LAN IP, so we mint our own on
// first use, keep it in userData, and let the phone accept it once.
//
// Node has no X.509 writer, and pulling in a dependency (node-forge / selfsigned)
// just for this would add ~1 MB to the bundle for one call at startup, so the
// DER below is built by hand. It is a deliberately minimal profile: RSA-2048,
// SHA-256, CN + SAN (localhost and every current LAN address), CA:TRUE so iOS
// can be told to trust it as a root.

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

export interface CertPair {
	key: string;
	cert: string;
}

/** One DER TLV with the given tag byte and payload bytes. */
function tlv(tag: number, payload: Buffer): Buffer {
	const length = payload.length;
	if (length < 0x80) {
		return Buffer.concat([Buffer.from([tag, length]), payload]);
	}
	const lengthBytes: number[] = [];
	let remaining = length;
	while (remaining > 0) {
		lengthBytes.unshift(remaining & 0xff);
		remaining >>= 8;
	}
	return Buffer.concat([Buffer.from([tag, 0x80 | lengthBytes.length, ...lengthBytes]), payload]);
}

const seq = (...parts: Buffer[]) => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]) => tlv(0x31, Buffer.concat(parts));
const explicit = (n: number, ...parts: Buffer[]) => tlv(0xa0 | n, Buffer.concat(parts));
const utf8 = (value: string) => tlv(0x0c, Buffer.from(value, "utf8"));
const printableOid = (oid: string) => {
	const parts = oid.split(".").map((part) => Number(part));
	const first = 40 * parts[0] + parts[1];
	const bytes: number[] = [first];
	for (const part of parts.slice(2)) {
		const chunk: number[] = [];
		let value = part;
		chunk.unshift(value & 0x7f);
		value >>= 7;
		while (value > 0) {
			chunk.unshift((value & 0x7f) | 0x80);
			value >>= 7;
		}
		bytes.push(...chunk);
	}
	return tlv(0x06, Buffer.from(bytes));
};

const OID_CN = "2.5.4.3";
const OID_ORG = "2.5.4.10";
const OID_SHA256_RSA = "1.2.840.113549.1.1.11";
const OID_BASIC_CONSTRAINTS = "2.5.29.19";
const OID_KEY_USAGE = "2.5.29.15";
const OID_EXT_KEY_USAGE = "2.5.29.37";
const OID_SAN = "2.5.29.17";
const OID_SERVER_AUTH = "1.3.6.1.5.5.7.3.1";

function asnInteger(bytes: Buffer): Buffer {
	// Positive integers: prepend 0x00 when the high bit would read as negative.
	const body = bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes;
	return tlv(0x02, body);
}

function utcTime(date: Date): Buffer {
	const pad = (value: number) => String(value).padStart(2, "0");
	const stamp = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(
		date.getUTCDate(),
	)}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
	return tlv(0x17, Buffer.from(stamp, "ascii"));
}

function ipToSanBytes(ip: string): Buffer {
	if (ip.includes(":")) {
		// IPv6 as 8 big-endian groups, expanding "::" is overkill for our own
		// addresses — we only ever advertise IPv4 LAN addresses to phones.
		throw new Error(`unsupported IPv6 SAN: ${ip}`);
	}
	const octets = ip.split(".").map((part) => Number(part));
	return Buffer.from([octets[0], octets[1], octets[2], octets[3]]);
}

function nameNode(commonName: string, org: string): Buffer {
	return seq(
		set(seq(printableOid(OID_CN), utf8(commonName)), seq(printableOid(OID_ORG), utf8(org))),
	);
}

/**
 * Builds a self-signed server certificate valid for `hosts` (DNS names and
 * IPv4 addresses) for the next `days` days.
 */
export function createSelfSignedCert(hosts: string[], days = 3650): CertPair {
	const { privateKey, publicKey } = generateKeyPairSync("rsa", {
		modulusLength: 2048,
		publicKeyEncoding: { type: "spki", format: "der" },
		privateKeyEncoding: { type: "pkcs8", format: "pem" },
	});

	const serial = asnInteger(randomBytes(16));
	const now = new Date();
	const notBefore = utcTime(new Date(now.getTime() - 24 * 60 * 60 * 1000));
	const notAfter = utcTime(new Date(now.getTime() + days * 24 * 60 * 60 * 1000));

	const altNameEntries = hosts.map((host) =>
		/^\d+\.\d+\.\d+\.\d+$/.test(host)
			? tlv(0x87, ipToSanBytes(host))
			: tlv(0x82, Buffer.from(host, "ascii")),
	);

	const extensions = seq(
		seq(
			printableOid(OID_BASIC_CONSTRAINTS),
			tlv(0x01, Buffer.from([0xff])),
			tlv(0x04, Buffer.from([0x30, 0x03, 0x01, 0x01, 0xff])),
		),
		// digitalSignature | keyEncipherment | keyCertSign
		seq(
			printableOid(OID_KEY_USAGE),
			tlv(0x01, Buffer.from([0xff])),
			// digitalSignature | keyEncipherment | keyCertSign, 2 unused bits.
			tlv(0x04, Buffer.from([0x03, 0x02, 0x02, 0xa4])),
		),
		seq(
			printableOid(OID_EXT_KEY_USAGE),
			tlv(0x04, seq(printableOid(OID_SERVER_AUTH))),
		),
		seq(printableOid(OID_SAN), tlv(0x04, seq(...altNameEntries))),
	);

	const sigAlg = seq(printableOid(OID_SHA256_RSA), tlv(0x05, Buffer.alloc(0)));

	const tbs = seq(
		explicit(0, asnInteger(Buffer.from([2]))),
		serial,
		sigAlg,
		nameNode("Wuyou Phone Link", "Wuyou Beike"),
		seq(notBefore, notAfter),
		nameNode("Wuyou Phone Link", "Wuyou Beike"),
		publicKey as Buffer,
		explicit(3, extensions),
	);

	const signature = sign("sha256", tbs, privateKey);
	const certDer = seq(tbs, sigAlg, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));

	const pem = (label: string, der: Buffer) => {
		const body = der.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd();
		return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
	};

	return {
		key: privateKey as unknown as string,
		cert: pem("CERTIFICATE", certDer),
	};
}

/** Stable identity for the generated certificate, so we can tell when hosts changed. */
export function certFingerprint(certPem: string): string {
	const der = Buffer.from(
		certPem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "").replace(/\s+/g, ""),
		"base64",
	);
	return createHash("sha256").update(der).digest("hex").slice(0, 16);
}
