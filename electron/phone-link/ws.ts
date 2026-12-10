// A deliberately small RFC 6455 server: enough for two browsers exchanging JSON
// signalling messages, and no more.
//
// It exists instead of the `ws` package because `ws` is only present here as
// somebody else's transitive dependency — bundling it into the main process would
// ship a package we do not actually depend on. What we need from the protocol is
// tiny: the 101 handshake, masked client text frames, ping/pong, and close. No
// extensions, no fragmentation (both browsers send these small messages whole),
// no binary payloads.

import { createHash } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface WsConnection {
	/** Text frames only — every message we exchange is JSON. */
	send(text: string): void;
	close(): void;
	onMessage(listener: (text: string) => void): void;
	onClose(listener: () => void): void;
	readonly open: boolean;
}

export type WsHandler = (
	connection: WsConnection,
	url: URL,
	request: IncomingMessage,
) => void;

function encodeFrame(payload: Buffer, opcode: number): Buffer {
	const length = payload.length;
	let header: Buffer;
	if (length < 126) {
		header = Buffer.from([0x80 | opcode, length]);
	} else if (length < 65536) {
		header = Buffer.alloc(4);
		header[0] = 0x80 | opcode;
		header[1] = 126;
		header.writeUInt16BE(length, 2);
	} else {
		header = Buffer.alloc(10);
		header[0] = 0x80 | opcode;
		header[1] = 127;
		header.writeBigUInt64BE(BigInt(length), 2);
	}
	return Buffer.concat([header, payload]);
}

const textFrame = (text: string) => encodeFrame(Buffer.from(text, "utf8"), 0x1);

export function attachWebSocketServer(server: Server, handler: WsHandler, path = "/ws") {
	server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
		const url = new URL(request.url ?? path, "https://localhost");
		if (url.pathname !== path) {
			socket.destroy();
			return;
		}
		const key = request.headers["sec-websocket-key"];
		if (!key) {
			socket.destroy();
			return;
		}
		const accept = createHash("sha1")
			.update(key + GUID)
			.digest("base64");
		socket.write(
			[
				"HTTP/1.1 101 Switching Protocols",
				"Upgrade: websocket",
				"Connection: Upgrade",
				`Sec-WebSocket-Accept: ${accept}`,
				"",
				"",
			].join("\r\n"),
		);

		let open = true;
		let buffer = Buffer.alloc(0);
		let messageListener: ((text: string) => void) | null = null;
		let closeListener: (() => void) | null = null;

		const shutdown = () => {
			if (!open) return;
			open = false;
			try {
				socket.write(encodeFrame(Buffer.alloc(0), 0x8));
			} catch {
				// Already gone; destroying the socket below is the rest of the job.
			}
			socket.destroy();
			const listener = closeListener;
			closeListener = null;
			listener?.();
		};

		const connection: WsConnection = {
			get open() {
				return open;
			},
			send: (text: string) => {
				if (open) socket.write(textFrame(text));
			},
			close: shutdown,
			onMessage: (listener) => {
				messageListener = listener;
			},
			onClose: (listener) => {
				closeListener = listener;
			},
		};

		socket.on("data", (chunk: Buffer) => {
			buffer = Buffer.concat([buffer, chunk]);
			while (open) {
				if (buffer.length < 2) return;
				const opcode = buffer[0] & 0x0f;
				const masked = (buffer[1] & 0x80) !== 0;
				let length = buffer[1] & 0x7f;
				let offset = 2;
				if (length === 126) {
					if (buffer.length < 4) return;
					length = buffer.readUInt16BE(2);
					offset = 4;
				} else if (length === 127) {
					if (buffer.length < 10) return;
					length = Number(buffer.readBigUInt64BE(2));
					offset = 10;
				}
				const maskLength = masked ? 4 : 0;
				if (buffer.length < offset + maskLength + length) return;
				const mask = masked ? buffer.subarray(offset, offset + 4) : null;
				const payload = Buffer.from(
					buffer.subarray(offset + maskLength, offset + maskLength + length),
				);
				if (mask) {
					for (let index = 0; index < payload.length; index++) {
						payload[index] ^= mask[index % 4];
					}
				}
				buffer = buffer.subarray(offset + maskLength + length);

				if (opcode === 0x8) {
					shutdown();
					return;
				}
				if (opcode === 0x9) {
					// Ping → pong, echoing the payload as the spec requires.
					socket.write(encodeFrame(payload, 0xa));
					continue;
				}
				if (opcode === 0x1) messageListener?.(payload.toString("utf8"));
			}
		});
		socket.on("error", shutdown);
		socket.on("close", () => {
			if (!open) return;
			open = false;
			const listener = closeListener;
			closeListener = null;
			listener?.();
		});

		if (head.length > 0) socket.unshift(head);
		handler(connection, url, request);
	});
}
