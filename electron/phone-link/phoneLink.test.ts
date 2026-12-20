import { X509Certificate } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { request } from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSelfSignedCert } from "./cert";
import { PhoneLinkServer } from "./server";

function fetchInsecure(url: string): Promise<{ status: number; body: string }> {
	const parsed = new URL(url);
	return new Promise((resolve, reject) => {
		const req = request(
			{
				hostname: parsed.hostname,
				port: parsed.port,
				path: `${parsed.pathname}${parsed.search}`,
				rejectUnauthorized: false,
			},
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

/** HTTPS 上的 POST（手机侧的 /api/send）。 */
function postJson(url: string, body: unknown): Promise<{ status: number; body: string }> {
	const parsed = new URL(url);
	const payload = JSON.stringify(body);
	return new Promise((resolve, reject) => {
		const req = request(
			{
				hostname: parsed.hostname,
				port: parsed.port,
				path: `${parsed.pathname}${parsed.search}`,
				method: "POST",
				headers: {
					"content-type": "application/json",
					"content-length": Buffer.byteLength(payload),
				},
				rejectUnauthorized: false,
			},
			(response) => {
				let text = "";
				response.on("data", (chunk) => {
					text += String(chunk);
				});
				response.on("end", () => resolve({ status: response.statusCode ?? 0, body: text }));
			},
		);
		req.on("error", reject);
		req.end(payload);
	});
}

/**
 * 最小 WebSocket 客户端：握手 + 按帧收文本。
 * `waitFor` 用来等某一帧出现，因为服务端会先推 ready/peer 再转发 offer。
 */
function connectWs(
	port: number,
	code: string,
	role = "desk",
): Promise<{
	first: string;
	frames: string[];
	waitFor: (text: string, timeoutMs?: number) => Promise<boolean>;
	close: () => void;
}> {
	return new Promise((resolve, reject) => {
		const key = "dGhlIHNhbXBsZSBub25jZQ==";
		const socket = net.connect(port, "127.0.0.1", () => {
			socket.write(
				[
					`GET /ws?role=${role}&code=${code} HTTP/1.1`,
					"Host: 127.0.0.1",
					"Upgrade: websocket",
					"Connection: Upgrade",
					`Sec-WebSocket-Key: ${key}`,
					"Sec-WebSocket-Version: 13",
					"",
					"",
				].join("\r\n"),
			);
		});
		let buffer = Buffer.alloc(0);
		let upgraded = false;
		const frames: string[] = [];
		const waiters: Array<{ text: string; resolve: (ok: boolean) => void; timer: NodeJS.Timeout }> =
			[];

		const check = (text: string) => {
			for (let index = waiters.length - 1; index >= 0; index--) {
				if (!text.includes(waiters[index].text)) continue;
				const waiter = waiters[index];
				clearTimeout(waiter.timer);
				waiters.splice(index, 1);
				waiter.resolve(true);
			}
		};

		const drain = () => {
			while (buffer.length >= 2) {
				let length = buffer[1] & 0x7f;
				let offset = 2;
				if (length === 126) {
					if (buffer.length < 4) return;
					length = buffer.readUInt16BE(2);
					offset = 4;
				}
				if (buffer.length < offset + length) return;
				const text = buffer.subarray(offset, offset + length).toString("utf8");
				buffer = buffer.subarray(offset + length);
				frames.push(text);
				check(text);
			}
		};

		socket.on("data", (chunk) => {
			buffer = Buffer.concat([buffer, chunk]);
			if (!upgraded) {
				const headerEnd = buffer.indexOf("\r\n\r\n");
				if (headerEnd < 0) return;
				if (!buffer.subarray(0, headerEnd).toString().includes("101")) {
					reject(new Error("handshake refused"));
					return;
				}
				upgraded = true;
				buffer = buffer.subarray(headerEnd + 4);
				const client = {
					get first() {
						return frames[0] ?? "";
					},
					get frames() {
						return frames;
					},
					waitFor: (text: string, timeoutMs = 1500) =>
						new Promise<boolean>((done) => {
							if (frames.some((frame) => frame.includes(text))) {
								done(true);
								return;
							}
							const timer = setTimeout(() => done(false), timeoutMs);
							waiters.push({ text, resolve: done, timer });
						}),
					close: () => socket.destroy(),
				};
				drain();
				resolve(client);
			}
			drain();
		});
		socket.on("error", reject);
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
			expect(page.body).toContain("无忧录课 · 手机摄像头");
			expect(page.body).toContain("getUserMedia");
			// 编辑端的信令走这条回环明文通道，不经过证书判定。
			expect(server.info.loopbackPort).toBeGreaterThan(0);
			const received: unknown[] = [];
			const desk = await connectWs(server.info.loopbackPort, server.info.code);
			expect(await desk.waitFor('"ready"')).toBe(true);
			desk.close();
			// 编辑端不再自己开 WebSocket：主进程把它当成 desk 端点，经 IPC 转发。
			const bridge = server.bindDesk({ outbound: (message) => received.push(message) });
			expect(received.some((message) => (message as { type?: string }).type === "ready")).toBe(
				true,
			);
			expect(bridge.open).toBe(true);
			// 没有手机时发来的信令不报错、也不外泄。
			bridge.receive({ type: "offer", sdp: { type: "offer", sdp: "v=0" } });
			bridge.close();
			expect(bridge.open).toBe(false);
			const regenerated = server.regenerateCode();
			expect(regenerated).toMatch(/^\d{4}$/);
		} finally {
			server.stop();
		}
	});
});

describe("phone link relay without a renderer socket", () => {
	it("routes the desk over the bridge: phone arrival and offers both cross over", async () => {
		const server = await PhoneLinkServer.start({
			certDir: mkdtempSync(join(tmpdir(), "wuyou-phone-bridge-")),
			port: 18510,
		});
		try {
			const deskMessages: Array<{ type?: string; [key: string]: unknown }> = [];
			const bridge = server.bindDesk({
				outbound: (message) => deskMessages.push(message as { type?: string }),
			});
			// 手机端用同一条回环通道模拟（真正的手机走 TLS，服务端处理完全一致）。
			const phone = await connectWs(server.info.loopbackPort, server.info.code, "phone");
			expect(deskMessages.some((message) => message.type === "peer")).toBe(true);
			bridge.receive({ type: "offer", sdp: { type: "offer", sdp: "v=0\r\n" } });
			expect(await phone.waitFor('"offer"')).toBe(true);
			phone.close();
			bridge.close();
		} finally {
			server.stop();
		}
	});
});

describe("phone link over https long polling", () => {
	it("pairs a phone with plain requests: desk offer down, phone answer up", async () => {
		const server = await PhoneLinkServer.start({
			certDir: mkdtempSync(join(tmpdir(), "wuyou-phone-poll-")),
			port: 18520,
		});
		try {
			const deskMessages: Array<{ type?: string; [key: string]: unknown }> = [];
			const bridge = server.bindDesk({
				outbound: (message) => deskMessages.push(message as { type?: string }),
			});
			const base = `https://127.0.0.1:${server.info.port}`;
			const code = server.info.code;
			// 手机第一次轮询就等于「接入」：服务端会立刻把 peer 通知塞回队列。
			const first = await fetchInsecure(`${base}/api/poll?code=${code}`);
			expect(first.status).toBe(200);
			const firstBatch = JSON.parse(first.body) as Array<{ type?: string; connected?: boolean }>;
			expect(firstBatch.some((message) => message.type === "peer" && message.connected)).toBe(true);
			expect(deskMessages.some((message) => message.type === "peer")).toBe(true);

			bridge.receive({ type: "offer", sdp: { type: "offer", sdp: "v=0\r\n" } });
			const second = await fetchInsecure(`${base}/api/poll?code=${code}&t=${Date.now()}`);
			expect(
				(JSON.parse(second.body) as Array<{ type?: string }>).some((m) => m.type === "offer"),
			).toBe(true);

			const ack = await postJson(`${base}/api/send?code=${code}`, {
				type: "answer",
				sdp: { type: "answer", sdp: "v=0" },
			});
			expect(ack.status).toBe(204);
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(deskMessages.some((message) => message.type === "answer")).toBe(true);

			const denied = await fetchInsecure(`${base}/api/poll?code=0000`);
			expect(denied.status).toBe(403);

			bridge.close();
		} finally {
			server.stop();
		}
	});
});

describe("phone link after the phone goes away", () => {
	it("rebuilds the long-poll channel once the watchdog hung the old one", async () => {
		const server = await PhoneLinkServer.start({
			certDir: mkdtempSync(join(tmpdir(), "wuyou-phone-repoll-")),
			port: 18530,
		});
		try {
			const deskMessages: Array<{ type?: string; [key: string]: unknown }> = [];
			const bridge = server.bindDesk({
				outbound: (message) => deskMessages.push(message as { type?: string }),
			});
			const base = `https://127.0.0.1:${server.info.port}/api`;
			const code = server.info.code;
			await fetchInsecure(`${base}/poll?code=${code}`);
			expect(deskMessages.some((message) => message.type === "peer")).toBe(true);

			// 手机合上页面后没有任何回调，只能靠 45s 没轮询来挂断；把计时器拨到过去，
			// 让 watchdog 立刻动手（它每 5s 跑一次）。
			const internals = server as unknown as { httpPhoneLastPoll: number };
			internals.httpPhoneLastPoll = 0;
			await new Promise((resolve) => setTimeout(resolve, 6000));

			deskMessages.length = 0;
			const again = await fetchInsecure(`${base}/poll?code=${code}`);
			expect(again.status).toBe(200);
			const batch = JSON.parse(again.body) as Array<{ type?: string; connected?: boolean }>;
			expect(batch.some((message) => message.type === "peer" && message.connected)).toBe(true);
			expect(deskMessages.some((message) => message.type === "peer")).toBe(true);
			bridge.close();
		} finally {
			server.stop();
		}
	}, 20000);
});
