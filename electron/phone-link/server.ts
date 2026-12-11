// The LAN bridge the phone connects to: one HTTPS server serving the phone page
// plus a WebSocket that relays WebRTC signalling between the phone and the
// editor. Media itself never touches this socket — the two browsers talk peer to
// peer over the LAN, which is also why pairing works with no internet and no
// router: no STUN/TURN is configured, so ICE only produces host candidates.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { type CertPair, createSelfSignedCert } from "./cert";
import { PHONE_PAGE_HTML } from "./page";
import { attachWebSocketServer, type WsConnection } from "./ws";

export interface PhoneLinkInfo {
	port: number;
	code: string;
	/** Addresses the phone can open; the best LAN address first. */
	urls: string[];
	/** Every IPv4 LAN address on this machine — the UI lists them for hotspot setups. */
	lanIps: string[];
	/**
	 * Plain-HTTP port on 127.0.0.1 carrying only the signalling WebSocket.
	 * The editor dials this instead of the TLS port: Chromium's trust verdict for a
	 * self-signed certificate is app-global and was being denied elsewhere in the
	 * app, which turned every pairing into "本机连接服务无响应".
	 */
	loopbackPort: number;
}

export interface PhoneLinkEvents {
	onPhoneConnected?: () => void;
	onPhoneDisconnected?: () => void;
	onError?: (message: string) => void;
}

/**
 * The editor's side of the relay, without a socket.
 *
 * The renderer used to dial `ws://127.0.0.1:<loopbackPort>` itself. In the packed
 * app that socket sometimes never opened at all (no offer ever reached the phone,
 * while both sides claimed to be waiting), and nothing in the renderer could tell
 * why. Anything the renderer sends now travels over IPC, and main hands it to this
 * virtual desk connection instead, so the relay has exactly one path.
 */
export interface DeskBridge {
	/** Editor → server, i.e. what the renderer would have written to the socket. */
	receive(message: unknown): void;
	readonly open: boolean;
	close(): void;
}

const PHONE_PATH = "/p";

export function lanIPv4Addresses(): string[] {
	const addresses: string[] = [];
	for (const entries of Object.values(networkInterfaces())) {
		for (const entry of entries ?? []) {
			if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
		}
	}
	return addresses;
}

function ensureCert(dir: string, hosts: string[]): CertPair {
	const keyPath = join(dir, "phone-link.key.pem");
	const certPath = join(dir, "phone-link.cert.pem");
	const hostPath = join(dir, "phone-link.hosts.txt");
	// SANs have to cover the address the phone actually dials, and that changes
	// with the network (a hotspot gives a different subnet than the office WiFi),
	// so a certificate is reused only while the host list is identical.
	const hostList = ["localhost", "127.0.0.1", ...hosts].sort().join(",");
	if (existsSync(keyPath) && existsSync(certPath) && existsSync(hostPath)) {
		if (readFileSync(hostPath, "utf8").trim() === hostList) {
			return { key: readFileSync(keyPath, "utf8"), cert: readFileSync(certPath, "utf8") };
		}
	}
	const pair = createSelfSignedCert(["localhost", "127.0.0.1", ...hosts]);
	writeFileSync(keyPath, pair.key, { mode: 0o600 });
	writeFileSync(certPath, pair.cert);
	writeFileSync(hostPath, hostList);
	return pair;
}

function randomCode(): string {
	let code = "";
	for (let index = 0; index < 4; index++) code += Math.floor(Math.random() * 10).toString();
	return code;
}

export class PhoneLinkServer {
	private http: HttpServer | null = null;
	private loopback: HttpServer | null = null;
	readonly info: PhoneLinkInfo;
	private phone: WsConnection | null = null;
	private desk: WsConnection | null = null;

	private constructor(info: PhoneLinkInfo) {
		this.info = info;
	}

	static async start(options: {
		certDir: string;
		port?: number;
		events?: PhoneLinkEvents;
	}): Promise<PhoneLinkServer> {
		const lanIps = lanIPv4Addresses();
		const hosts = lanIps.length > 0 ? lanIps : ["192.168.1.10"];
		const pair = ensureCert(options.certDir, hosts);
		const { server, port } = await listenWithFallback(pair, options.port ?? 8443, options.events);

		const urls = (lanIps.length > 0 ? lanIps : ["127.0.0.1"]).map(
			(ip) => `https://${ip}:${port}${PHONE_PATH}`,
		);
		// Loopback signalling: no TLS, so no certificate verdict is involved.
		const loopback = createHttpServer((_request, response) => {
			response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
			response.end("not found");
		});
		const loopbackPort = await new Promise<number>((resolve, reject) => {
			loopback.once("error", reject);
			loopback.listen(0, "127.0.0.1", () => {
				resolve((loopback.address() as { port: number }).port);
			});
		});

		const instance = new PhoneLinkServer({
			port,
			code: randomCode(),
			urls,
			lanIps,
			loopbackPort,
		});
		instance.http = server;
		instance.loopback = loopback;
		instance.attach(server, options.events ?? {});
		instance.attach(loopback, options.events ?? {});
		return instance;
	}

	/** Both servers share the same relay: the phone arrives over TLS, the desk on loopback. */
	private attach(server: HttpServer, events: PhoneLinkEvents) {
		attachWebSocketServer(server, (connection, url) => {
			this.onSocket(connection, events, {
				role: url.searchParams.get("role") ?? "phone",
				code: url.searchParams.get("code") ?? "",
			});
		});
	}

	private onSocket(
		connection: WsConnection,
		events: PhoneLinkEvents,
		identity: { role: string; code: string },
	) {
		if (identity.code !== this.info.code) {
			connection.send(JSON.stringify({ type: "error", message: "配对码不对，请核对电脑上显示的数字" }));
			connection.close();
			return;
		}

		if (identity.role === "desk") {
			this.desk?.close();
			this.desk = connection;
			connection.send(JSON.stringify({ type: "ready", role: "desk" }));
			if (this.phone) connection.send(JSON.stringify({ type: "peer", connected: true }));
		} else {
			this.phone?.close();
			this.phone = connection;
			events.onPhoneConnected?.();
			this.broadcast({ type: "peer", connected: true });
		}

		connection.onMessage((text) => {
			const other = connection === this.desk ? this.phone : this.desk;
			if (other?.open) other.send(text);
		});

		connection.onClose(() => {
			if (connection === this.phone) {
				this.phone = null;
				events.onPhoneDisconnected?.();
				this.broadcast({ type: "peer", connected: false });
			} else if (connection === this.desk) {
				this.desk = null;
			}
		});
	}

	private broadcast(message: unknown) {
		const payload = JSON.stringify(message);
		this.desk?.send(payload);
		this.phone?.send(payload);
	}

	/**
	 * Register the editor as the desk endpoint over callbacks instead of a socket.
	 *
	 * It goes through the same `onSocket` path as a socket desk — same code check,
	 * same relay to the phone, same "a phone is already waiting" notice — so the
	 * phone side cannot tell the difference.
	 */
	bindDesk(options: { outbound: (message: unknown) => void; events?: PhoneLinkEvents }): DeskBridge {
		const messageListeners: Array<(text: string) => void> = [];
		const closedListeners: Array<() => void> = [];
		let open = true;
		const connection: WsConnection = {
			get open() {
				return open;
			},
			send: (text: string) => {
				let parsed: unknown;
				try {
					parsed = JSON.parse(text);
				} catch {
					return;
				}
				options.outbound(parsed);
			},
			close: () => {
				if (!open) return;
				open = false;
				closedListeners.splice(0).forEach((listener) => listener());
			},
			onMessage: (listener) => {
				messageListeners.push(listener);
			},
			onClose: (listener) => {
				closedListeners.push(listener);
			},
		};
		this.onSocket(connection, options.events ?? {}, { role: "desk", code: this.info.code });
		return {
			get open() {
				return open;
			},
			receive: (message: unknown) => {
				if (!open) return;
				const text = JSON.stringify(message);
				messageListeners.slice().forEach((listener) => listener(text));
			},
			close: () => connection.close(),
		};
	}

	/** A fresh pairing code, for "重新配对" without restarting the server. */
	regenerateCode(): string {
		const next = randomCode();
		this.info.code = next;
		this.phone?.close();
		this.desk?.close();
		this.phone = null;
		this.desk = null;
		return next;
	}

	stop() {
		this.phone?.close();
		this.desk?.close();
		this.phone = null;
		this.desk = null;
		this.http?.close();
		this.http = null;
		this.loopback?.close();
		this.loopback = null;
	}
}

function listenWithFallback(
	pair: CertPair,
	startPort: number,
	events: PhoneLinkEvents | undefined,
): Promise<{ server: HttpServer; port: number }> {
	const attempt = (port: number): Promise<HttpServer> =>
		new Promise((resolve, reject) => {
			const server = createHttpsServer(
				{ key: pair.key, cert: pair.cert, minVersion: "TLSv1.2" },
				(request, response) => {
					const url = new URL(request.url ?? "/", "https://localhost");
					if (url.pathname === PHONE_PATH || url.pathname === "/") {
						response.writeHead(200, {
							"content-type": "text/html; charset=utf-8",
							"cache-control": "no-store",
						});
						response.end(PHONE_PAGE_HTML);
						return;
					}
					response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
					response.end("not found");
				},
			);
			server.once("error", (error: NodeJS.ErrnoException) => {
				server.close();
				if (error.code === "EADDRINUSE" && port < startPort + 20) {
					resolve(attempt(port + 1));
					return;
				}
				events?.onError?.(error.message);
				reject(error);
			});
			server.listen(port, "0.0.0.0", () => {
				resolve(server);
			});
		});

	return attempt(startPort).then((server) => ({
		server,
		port: (server.address() as { port: number }).port,
	}));
}
