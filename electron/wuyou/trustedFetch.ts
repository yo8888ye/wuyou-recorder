/**
 * 让主进程里的 fetch 信任我们自己的服务器证书。
 *
 * 背景：桌面端原来只有 Chromium 网络栈（net.request / setCertificateVerifyProc + SPKI 钉）
 * 认这张自签证书；AI 对话走的是 LangChain → OpenAI SDK → Node 的全局 fetch（undici），
 * 那是另一套 TLS 实现，看到自签证书直接抛 "Connection error"，面板上就显示
 * "Empty response from model … error=Error: Connection error"。
 *
 * 做法：只劫持发往本站域名的请求，改用 node:https 并带上证书本身作为信任锚；
 * 其余域名原样交给原来的 fetch。不动全局 TLS 校验，也不关 rejectUnauthorized。
 */
import https from "node:https";
import { Readable } from "node:stream";

// 只在请求落到"自签证书的 IP"时才需要拿证书本身当信任锚。
// 2027-01-01 起客户端统一走 https://51bk.net（正式证书），域名请求直接放行给原 fetch。
const WUYOU_HOST = "117.72.113.2";
const PUBLIC_HOSTS = new Set(["51bk.net", "www.51bk.net"]);
const WUYOU_CA = `-----BEGIN CERTIFICATE-----
MIIDIDCCAgigAwIBAgIUEWjR3kn4xgWuyFJyDIX1JkArWXAwDQYJKoZIhvcNAQEL
BQAwFzEVMBMGA1UEAwwMMTE3LjcyLjExMy4yMB4XDTI2MTExODE2MTkxM1oXDTI5
MDIyMDE2MTkxM1owFzEVMBMGA1UEAwwMMTE3LjcyLjExMy4yMIIBIjANBgkqhkiG
9w0BAQEFAAOCAQ8AMIIBCgKCAQEApSRIWjYIdDQ0g9EhiLvVA7xPhpRnsh1ZrDF4
gJlaIjA1Ne2e0ZKJB6kb1l0FvAoI/PXnjZWurF15C1SLXMhmLC3GpfIf6wgtsScC
XETE904FOHdRim6CQXPRnfse57pUAYYteJND/o1PH8vsR+XD/jdFdKORI5gyDwmD
S41FBUEmBxYpBZ6uYdSVlNyNFpHKIYhhShL7UMiBVbO0/yw9M89WrmlsbvUh93cx
TY4DAKBpvz5fvqTfYGi+5dnH4sSVJFdPJ0hdN9CROXlSjnuH+zbTzKwZU3p9HkQs
o7A5DE6G6GNPN6p2qI0EqZjMQigbObVFIKKDytdKii229i3FbQIDAQABo2QwYjAd
BgNVHQ4EFgQUkL3TIQ4zuppWlf7mMy0wvk+L2s4wHwYDVR0jBBgwFoAUkL3TIQ4z
uppWlf7mMy0wvk+L2s4wDwYDVR0TAQH/BAUwAwEB/zAPBgNVHREECDAGhwR1SHEC
MA0GCSqGSIb3DQEBCwUAA4IBAQCSd5/D6OVmPeGZpWs5lVc3t7PanD6gU6ScKdky
PdjNJZlwpimIrRtrOo65QrDNR5yS33ou8rVntKWOkUwqItrXGWDqcLymaKf812Of
hSIAHfbvc6oAA9r6/rfV6ofB7jOVWx8ZeXgmzxF7RykppFWQmuMdeZUcVyYIOFRA
lMcMox1Bd090uPfDmhMmYebYzIT4mvl7gOMkvYiBwCZe1AGyL/o17SXxImhyCh+u
sgVFczCpvBTwhiUER2dgBI/fRDIwpF8AHVSSIFwP449gOcvWFbLwMdqKYFwOVVmc
NYBGs7BkPDqgK7ukym3dr3JQXX3eYEhoqYrJFd4+YMK3HZAC
-----END CERTIFICATE-----`;

let installed = false;

function targetUrl(input: unknown): URL | null {
	try {
		if (typeof input === "string") return new URL(input);
		if (input instanceof URL) return input;
		if (input && typeof input === "object" && "url" in input) return new URL(String((input as { url: unknown }).url));
	} catch {
		/* 非法 URL 交给原 fetch 去报错 */
	}
	return null;
}

async function bodyToBuffer(body: unknown): Promise<Buffer | null> {
	if (body === null || body === undefined) return null;
	if (typeof body === "string") return Buffer.from(body, "utf8");
	if (body instanceof Uint8Array) return Buffer.from(body);
	if (body instanceof ArrayBuffer) return Buffer.from(new Uint8Array(body));
	if (body instanceof ReadableStream) {
		const reader = body.getReader();
		const chunks: Buffer[] = [];
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(Buffer.from(value as Uint8Array));
		}
		return Buffer.concat(chunks);
	}
	return null;
}

/** 只对本站发起的请求走自定义证书；其他一切照旧。 */
export function installWuyouTrustedFetch(): void {
	if (installed) return;
	installed = true;
	const original = globalThis.fetch;
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = targetUrl(input);
		if (!url || (url.hostname !== WUYOU_HOST && !PUBLIC_HOSTS.has(url.hostname))) {
			return original(input as string, init);
		}
		if (PUBLIC_HOSTS.has(url.hostname)) {
			// 正式证书，系统信任链直接过，不必劫持
			return original(input as string, init);
		}
		const headers: Record<string, string> = {};
		const rawHeaders =
			init?.headers ?? (input && typeof input === "object" && "headers" in input ? (input as { headers: Headers }).headers : undefined);
		if (rawHeaders) {
			new Headers(rawHeaders as HeadersInit).forEach((value, key) => {
				headers[key] = value;
			});
		}
		const body =
			init?.body !== undefined ? await bodyToBuffer(init.body) : input && typeof input === "object" && "body" in input ? (input as { body: unknown }).body : null;
		const payload = body === null ? null : Buffer.isBuffer(body) ? body : await bodyToBuffer(body);
		if (payload) {
			headers["content-length"] = String(payload.length);
		}
		const res = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
			const req = https.request(
				{
					protocol: url.protocol,
					hostname: url.hostname,
					port: url.port || 443,
					path: url.pathname + url.search,
					method: (init?.method ?? "GET").toUpperCase(),
					headers,
					ca: WUYOU_CA,
				},
				resolve,
			);
			// 流式响应（SSE）需要边收边转发，不能等 body 全部到齐
			if (init?.signal) {
				const abort = () => req.destroy(new Error("aborted"));
				if (init.signal.aborted) abort();
				else init.signal.addEventListener("abort", abort, { once: true });
			}
			req.on("error", reject);
			if (payload) req.write(payload);
			req.end();
		});
		// Response 不允许 204/304 带 body
		const bodyStream = res.statusCode === 204 || res.statusCode === 304 ? null : (Readable.toWeb(res) as ReadableStream);
		return new Response(bodyStream as BodyInit | null, {
			status: res.statusCode ?? 500,
			statusText: res.statusMessage ?? "",
			headers: res.headers as unknown as HeadersInit,
		});
	}) as typeof fetch;
}
