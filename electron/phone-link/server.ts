// The LAN bridge the phone connects to: one HTTPS server serving the phone page
// plus a WebSocket that relays WebRTC signalling between the phone and the
// editor. Media itself never touches this socket — the two browsers talk peer to
// peer over the LAN, which is also why pairing works with no internet and no
// router: no STUN/TURN is configured, so ICE only produces host candidates.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
	createServer as createHttpServer,
	type Server as HttpServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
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
/**
 * 手机端不走 WebSocket 的传输：HTTPS 上的长轮询。
 *
 * 打包后的手机浏览器里，`wss://<本机自签证书>` 有时连不上也不报错（页面显示「已就绪」
 * 而电脑那头什么也没收到），而同一个域名下的普通 HTTPS 请求一直是通的（页面本身就是
 * 这么下来的）。手机这半边因此改成一问一答的长轮询：POST 发、GET 收，全部走普通
 * HTTPS，不经过任何 WebSocket 握手。
 */
export interface HttpPhoneBridge {
	/** 手机 → 电脑：手机上发来的一条信令。 */
	receive(message: unknown): void;
	/** 电脑 → 手机：取出排队中的信令，没有就等 `timeoutMs` 再返回空数组。 */
	drain(timeoutMs?: number): Promise<unknown[]>;
	/** False once the watchdog hung this half up; the next poll has to build a new one. */
	readonly open: boolean;
}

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
	/** The desk bridge's events. The phone's own arrival goes here too: closing the desk's
	 *  socket (`this.events`) never learns about it, which left "连接中" on the PC while the
	 *  phone said 已就绪 (real machine, 2.8.7). */
	private deskEvents: PhoneLinkEvents = {};
	private events: PhoneLinkEvents = {};
	/** 手机这半边要么走 WebSocket，要么走 HTTPS 长轮询（见 HttpPhoneBridge）。 */
	private httpPhone: HttpPhoneBridge | null = null;
	private httpPhoneLastPoll = 0;
	private httpPhoneWatchdog: NodeJS.Timeout | null = null;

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
		// The HTTPS request handler needs the instance for /api/poll & /api/send, but it is
		// created before the instance exists — the holder bridges that.
		const holder: { instance: PhoneLinkServer | null } = { instance: null };
		const { server, port } = await listenWithFallback(
			pair,
			options.port ?? 8443,
			options.events,
			holder,
		);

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
		instance.events = options.events ?? {};
		holder.instance = instance;
		instance.attach(server, options.events ?? {});
		instance.attach(loopback, options.events ?? {});
		return instance;
	}

	/** Both servers share the same relay: the phone arrives over TLS, the desk on loopback. */
	private attach(server: HttpServer, events: PhoneLinkEvents) {
		attachWebSocketServer(server, (connection, url) => {
			const role = url.searchParams.get("role") ?? "phone";
			const code = url.searchParams.get("code") ?? "";
			console.info(
				`[phone-link] ws ${role} (code ${code || "-"} ${code === this.info.code ? "ok" : "mismatch"})`,
			);
			this.onSocket(connection, events, { role, code });
		});
	}

	private onSocket(
		connection: WsConnection,
		events: PhoneLinkEvents,
		identity: { role: string; code: string },
	) {
		if (identity.code !== this.info.code) {
			connection.send(
				JSON.stringify({ type: "error", message: "配对码不对，请核对电脑上显示的数字" }),
			);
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
			this.deskEvents.onPhoneConnected?.();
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
				this.deskEvents.onPhoneDisconnected?.();
				this.broadcast({ type: "peer", connected: false });
			} else if (connection === this.desk) {
				this.desk = null;
			}
		});
	}

	/**
	 * 只发给手机。
	 *
	 * `broadcast` 是给两端都要知道的事（对端在不在）。录制状态只有手机需要——电脑端
	 * 自己就是那个"正在录"的一方。手机不在线时静默丢弃，等它下次连上时再推。
	 */
	sendToPhone(message: unknown) {
		this.phone?.send(JSON.stringify(message));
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
	bindDesk(options: {
		outbound: (message: unknown) => void;
		events?: PhoneLinkEvents;
	}): DeskBridge {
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
		this.deskEvents = options.events ?? {};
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

	/**
	 * HTTPS 上的手机信令：`/api/send` 收、`/api/poll` 送（长轮询）。
	 * 返回 true 表示这个请求本类已经处理过，调用方不用再兜底。
	 */
	handleApiRequest(request: IncomingMessage, response: ServerResponse, url: URL): boolean {
		if (url.pathname !== "/api/poll" && url.pathname !== "/api/send") return false;
		const code = url.searchParams.get("code") ?? "";
		if (code !== this.info.code) {
			console.warn(`[phone-link] api ${url.pathname} with a stale code ${code || "-"}`);
			response.writeHead(403, {
				"content-type": "text/plain; charset=utf-8",
				"cache-control": "no-store",
			});
			response.end("pairing code mismatch");
			return true;
		}
		const phone = this.ensureHttpPhone();
		if (url.pathname === "/api/send" && request.method === "POST") {
			let body = "";
			let tooLarge = false;
			request.on("data", (chunk: Buffer) => {
				if (tooLarge) return;
				body += chunk.toString("utf8");
				// 信令只有几百字节的 SDP / ICE，超过这个量级一定是别的东西。
				if (body.length > 256 * 1024) tooLarge = true;
			});
			request.on("end", () => {
				if (tooLarge) {
					response.writeHead(413, { "content-type": "text/plain; charset=utf-8" });
					response.end("payload too large");
					return;
				}
				let message: unknown;
				try {
					message = JSON.parse(body);
				} catch {
					response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
					response.end("bad json");
					return;
				}
				phone.receive(message);
				response.writeHead(204, { "cache-control": "no-store" });
				response.end();
			});
			return true;
		}
		if (url.pathname === "/api/poll" && request.method === "GET") {
			this.httpPhoneLastPoll = Date.now();
			void phone.drain(25_000).then((messages) => {
				if (response.destroyed || response.writableEnded) return;
				this.httpPhoneLastPoll = Date.now();
				response.writeHead(200, {
					"content-type": "application/json; charset=utf-8",
					"cache-control": "no-store",
				});
				response.end(JSON.stringify(messages));
			});
			return true;
		}
		response.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
		response.end("method not allowed");
		return true;
	}

	/** 第一次轮询时才算「手机来了」，这样状态栏不会凭空点亮。 */
	private ensureHttpPhone(): HttpPhoneBridge {
		// 手机页面重开、或手机睡过去再回来时，上一个长轮询通道已经被 watchdog 挂断；
		// 把它当活人用，就会永远停在「连接中」——手机自己第一次轮询成功、显示「已就绪」，
		// 电脑这侧却再也不会收到 peer。所以挂断过的那一个直接丢掉，重新建。
		if (this.httpPhone?.open) return this.httpPhone;
		if (this.httpPhone) {
			console.info("[phone-link] dropping a hung phone channel, waiting for the next poll");
			this.httpPhone = null;
		}
		const queue: unknown[] = [];
		let sink: ((text: string) => void) | null = null;
		let waker: (() => void) | null = null;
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
				queue.push(parsed);
				const wake = waker;
				waker = null;
				wake?.();
			},
			close: () => {
				if (!open) return;
				open = false;
				console.info("[phone-link] phone channel closed (idle or page gone)");
				if (this.httpPhoneWatchdog) {
					clearInterval(this.httpPhoneWatchdog);
					this.httpPhoneWatchdog = null;
				}
				const wake = waker;
				waker = null;
				wake?.();
			},
			onMessage: (listener) => {
				sink = listener;
			},
			onClose: () => undefined,
		};
		this.httpPhoneLastPoll = Date.now();
		this.onSocket(connection, this.events, { role: "phone", code: this.info.code });
		// 手机合上页面 / 断网时没有任何回调，只能靠「多久没来轮询」判断掉线。
		this.httpPhoneWatchdog = setInterval(() => {
			if (Date.now() - this.httpPhoneLastPoll > 45_000) connection.close();
		}, 5_000);
		this.httpPhone = {
			get open() {
				return open;
			},
			receive: (message) => sink?.(JSON.stringify(message)),
			drain: (timeoutMs = 25_000) =>
				new Promise<unknown[]>((resolve) => {
					let settled = false;
					let timer: NodeJS.Timeout | undefined;
					const finish = () => {
						if (settled) return;
						settled = true;
						if (timer) clearTimeout(timer);
						waker = null;
						resolve(queue.splice(0, queue.length));
					};
					if (queue.length > 0) {
						finish();
						return;
					}
					timer = setTimeout(finish, timeoutMs);
					waker = finish;
				}),
		};
		return this.httpPhone;
	}

	/** Drop the polling phone (e.g. on stop) without leaving its watchdog behind. */
	private closeHttpPhone() {
		const bridge = this.httpPhone;
		this.httpPhone = null;
		if (this.httpPhoneWatchdog) {
			clearInterval(this.httpPhoneWatchdog);
			this.httpPhoneWatchdog = null;
		}
		bridge?.drain(1);
		if (this.phone) {
			this.phone.close();
			this.phone = null;
		}
	}

	/** A fresh pairing code, for "重新配对" without restarting the server. */
	regenerateCode(): string {
		const next = randomCode();
		this.info.code = next;
		this.closeHttpPhone();
		this.phone?.close();
		this.desk?.close();
		this.phone = null;
		this.desk = null;
		return next;
	}

	stop() {
		this.closeHttpPhone();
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
	holder?: { instance: PhoneLinkServer | null },
): Promise<{ server: HttpServer; port: number }> {
	const attempt = (port: number): Promise<HttpServer> =>
		new Promise((resolve, reject) => {
			const server = createHttpsServer(
				{ key: pair.key, cert: pair.cert, minVersion: "TLSv1.2" },
				(request: IncomingMessage, response: ServerResponse) => {
					const url = new URL(request.url ?? "/", "https://localhost");
					if (holder?.instance?.handleApiRequest(request, response, url)) return;
					if (url.pathname === PHONE_PATH || url.pathname === "/") {
						// 手机页被打开是最早的客观证据：打开过、但后来一直没有 phone connected，
						// 问题就在手机端（或码不对），不在电脑这侧。
						const askedCode = url.searchParams.get("code") ?? "";
						const ok = askedCode === holder?.instance?.info.code;
						console.info(
							`[phone-link] phone page opened (code ${askedCode || "-"} ${ok ? "ok" : "mismatch"})`,
						);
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
