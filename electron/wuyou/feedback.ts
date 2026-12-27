/* 问题反馈（2026-12-28）
 *
 * 客户端「帮助 → 问题反馈」：用户写一段描述、可贴几张截图，点提交时主进程把最近的
 * 主进程日志一起带上，POST 到 /api/feedback。后端落库 + 存文件，后台「问题反馈」页看。
 *
 * 为什么走主进程：登录 token 存在主进程（wuyou-session.json），后端又在自签证书的
 * 自有服务器上；渲染层直接 fetch 既拿不到凭据也不做证书放宽，multipart 也在 Node 侧
 * 拼比在渲染层拼稳。
 */
import os from "node:os";
import { app, ipcMain, net } from "electron";
import { mainLogFile } from "../diagnostics/main-log-file";
import { readWuyouSession } from "./auth";

const API_BASE = "https://117.72.113.2";
/** 带上去的日志尾部长度：够看出一次启动到出错，又不至于让上传变慢。 */
const LOG_TAIL_BYTES = 512 * 1024;

type ImagePayload = { name?: string; mime?: string; base64: string };

type SubmitPayload = {
	content?: string;
	category?: string;
	contact?: string;
	email?: string;
	title?: string;
	includeLog?: boolean;
	images?: ImagePayload[];
};

function logBundle(): { name: string; size: number; text: string } {
	const tail = mainLogFile.readTail(LOG_TAIL_BYTES) || "";
	const header = [
		`# 无忧录课 问题反馈日志`,
		`# 收集时间: ${new Date().toISOString()}`,
		`# 应用版本: ${app.getVersion()}`,
		`# 平台: ${process.platform} ${process.arch}`,
		`# 系统: ${os.version()} / ${os.release()}`,
		`# 日志文件: ${mainLogFile.filePath ?? "（不可用）"}`,
		`# 已知错误: ${mainLogFile.lastError ?? "无"}`,
		"",
	].join("\n");
	return {
		name: `wuyou-recorder-${app.getVersion()}-${Date.now()}.log`,
		size: header.length + tail.length,
		text: header + tail,
	};
}

function deviceInfo(): string {
	return JSON.stringify({
		appVersion: app.getVersion(),
		platform: process.platform,
		arch: process.arch,
		osVersion: os.version(),
		osRelease: os.release(),
		locale: app.getLocale(),
	});
}

/** 手拼 multipart：net.request 只认字节流，自己拼比引入依赖更可控。 */
function buildMultipart(
	fields: [string, string][],
	files: { field: string; filename: string; mime: string; data: Buffer }[],
): { body: Buffer; contentType: string } {
	const boundary = `wuyouFeedback${Date.now().toString(16)}`;
	const parts: Buffer[] = [];
	for (const [key, value] of fields) {
		parts.push(
			Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
				"utf-8",
			),
		);
	}
	for (const f of files) {
		parts.push(
			Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.filename}"\r\nContent-Type: ${f.mime}\r\n\r\n`,
				"utf-8",
			),
		);
		parts.push(f.data);
		parts.push(Buffer.from("\r\n", "utf-8"));
	}
	parts.push(Buffer.from(`--${boundary}--\r\n`, "utf-8"));
	return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function postFeedback(payload: SubmitPayload): Promise<{
	ok: boolean;
	status?: number;
	id?: number;
	error?: string;
}> {
	const content = (payload.content ?? "").trim();
	if (content.length < 5) return { ok: false, error: "请把问题描述写清楚一点（至少 5 个字）" };

	const images = Array.isArray(payload.images) ? payload.images.slice(0, 9) : [];
	const files: { field: string; filename: string; mime: string; data: Buffer }[] = [];
	for (let i = 0; i < images.length; i++) {
		const img = images[i];
		const b64 = (img.base64 ?? "").replace(/^data:[^;]+;base64,/, "");
		if (!b64) continue;
		const data = Buffer.from(b64, "base64");
		if (data.length === 0) continue;
		const mime = img.mime || "image/png";
		const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
		files.push({
			field: "images",
			filename: img.name || `screenshot-${i + 1}.${ext}`,
			mime,
			data,
		});
	}

	const fields: [string, string][] = [
		["content", content],
		["category", payload.category || "other"],
		["contact", payload.contact || ""],
		["email", payload.email || readWuyouSession().email || ""],
		["title", payload.title || ""],
		["device", deviceInfo()],
	];

	let includeLog = payload.includeLog !== false;
	if (includeLog) {
		const bundle = logBundle();
		if (bundle.text.trim().length > 0) {
			fields.push(["include_log", "1"]);
			files.push({
				field: "log",
				filename: bundle.name,
				mime: "text/plain",
				data: Buffer.from(bundle.text, "utf-8"),
			});
		} else {
			includeLog = false;
		}
	}
	if (!includeLog) fields.push(["include_log", "0"]);

	const { body, contentType } = buildMultipart(fields, files);
	const token = readWuyouSession().token;

	return new Promise((resolve) => {
		const req = net.request({ method: "POST", url: `${API_BASE}/api/feedback` });
		req.setHeader("Content-Type", contentType);
		req.setHeader("Content-Length", String(body.length));
		if (token) req.setHeader("Authorization", `Bearer ${token}`);
		let text = "";
		req.on("response", (res) => {
			res.on("data", (chunk) => {
				text += chunk.toString();
			});
			res.on("end", () => {
				let json: { ok?: boolean; id?: number; detail?: string; message?: string } | null = null;
				try {
					json = text ? JSON.parse(text) : null;
				} catch {
					json = null;
				}
				const status = res.statusCode;
				if (status >= 200 && status < 300 && json?.ok) {
					resolve({ ok: true, status, id: json.id });
					return;
				}
				resolve({
					ok: false,
					status,
					error: json?.detail || json?.message || `提交失败（HTTP ${status}）`,
				});
			});
		});
		req.on("error", (error) => resolve({ ok: false, error: `网络异常：${String(error)}` }));
		req.write(body);
		req.end();
	});
}

let bound = false;

export function registerWuyouFeedbackIpc(): void {
	if (bound) return;
	bound = true;
	ipcMain.handle("wuyou:feedback:logs", () => {
		const bundle = logBundle();
		return { name: bundle.name, size: bundle.size, path: mainLogFile.filePath ?? "" };
	});
	ipcMain.handle("wuyou:feedback:submit", (_e, payload: SubmitPayload) =>
		postFeedback(payload || {}),
	);
}
