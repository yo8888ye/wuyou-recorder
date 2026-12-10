import { request } from "node:https";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSelfSignedCert } from "./cert";
import { PhoneLinkServer } from "./server";

function fetchInsecure(url: string): Promise<{ status: number; body: string }> {
	const parsed = new URL(url);
	return new Promise((resolve, reject) => {
		const req = request(
			{ hostname: parsed.hostname, port: parsed.port, path: parsed.pathname, rejectUnauthorized: false },
			(response) => {
				let body = "";
				response.on("data", (chunk) => {
					body += String(chunk);
				});
				response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

describe("phone link certificate", () => {
	it("is self-signed, CA-capable and covers the local hosts", () => {
		const pair = createSelfSignedCert(["localhost", "127.0.0.1", "192.168.43.1"]);
		const x509 = new X509Certificate(pair.cert);
		expect(x509.subject).toContain("CN=Wuyou Phone Link");
		expect(x509.subjectAltName).toContain("IP Address:192.168.43.1");
		expect(x509.subjectAltName).toContain("IP Address:127.0.0.1");
		expect(x509.ca).toBe(true);
		expect(x509.verify(x509.publicKey)).toBe(true);
		expect(pair.key).toContain("BEGIN PRIVATE KEY");
	});
});

describe("phone link server", () => {
	it("serves the phone page over https and hands out a 4-digit pairing code", async () => {
		const server = await PhoneLinkServer.start({
			certDir: mkdtempSync(join(tmpdir(), "wuyou-phone-")),
			port: 18500,
		});
		try {
			expect(server.info.code).toMatch(/^\d{4}$/);
			expect(server.info.urls[0]).toMatch(/^https:\/\/[^/]+:(\d+)\/p$/);
			const page = await fetchInsecure(`https://127.0.0.1:${server.info.port}/p`);
			expect(page.status).toBe(200);
			expect(page.body).toContain("无忧备课 · 手机摄像头");
			expect(page.body).toContain("getUserMedia");
			const regenerated = server.regenerateCode();
			expect(regenerated).toMatch(/^\d{4}$/);
		} finally {
			server.stop();
		}
	});
});
