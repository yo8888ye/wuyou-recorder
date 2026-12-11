import net from "node:net";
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

/** 最小 WebSocket 客户端：只够读一条服务端文本帧。 */
function connectDesk(port: number, code: string): Promise<{ first: string; close: () => void }> {
	return new Promise((resolve, reject) => {
		const key = "dGhlIHNhbXBsZSBub25jZQ==";
		const socket = net.connect(port, "127.0.0.1", () => {
			socket.write(
				[
					`GET /ws?role=desk&code=${code} HTTP/1.1`,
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
		socket.on("data", (chunk) => {
			buffer = Buffer.concat([buffer, chunk]);
			if (buffer.includes("\r\n\r\n") && buffer.length > buffer.indexOf("\r\n\r\n") + 4) {
				const headerEnd = buffer.indexOf("\r\n\r\n") + 4;
				if (!buffer.subarray(0, headerEnd).toString().includes("101")) {
					reject(new Error("handshake refused"));
					return;
				}
				const frame = buffer.subarray(headerEnd);
				if (frame.length < 2) return;
				const length = frame[1] & 0x7f;
				if (frame.length < 2 + length) return;
				resolve({
					first: frame.subarray(2, 2 + length).toString("utf8"),
					close: () => socket.destroy(),
				});
			}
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
			expect(page.body).toContain("无忧备课 · 手机摄像头");
			expect(page.body).toContain("getUserMedia");
			// 编辑端的信令走这条回环明文通道，不经过证书判定。
			expect(server.info.loopbackPort).toBeGreaterThan(0);
			const desk = await connectDesk(server.info.loopbackPort, server.info.code);
			expect(desk.first).toContain('"ready"');
			desk.close();
			const regenerated = server.regenerateCode();
			expect(regenerated).toMatch(/^\d{4}$/);
		} finally {
			server.stop();
		}
	});
});
