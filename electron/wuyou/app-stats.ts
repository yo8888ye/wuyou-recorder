/* 使用统计心跳（2026-12-31）
 *
 * 后台要两个数：装了多少台设备、一台设备打开一次用多久。网站日志答不了，
 * 只能客户端自己说。做法：启动后 8 秒报一次（ev=start），之后每 5 分钟一次（ev=beat），
 * 退出时再报一次（ev=quit），带上本次会话已运行秒数 uptime_sec。
 *
 * device_id 存在 userData/wuyou-device.json，一台机器只有一个，卸载重装才会变。
 * 只报设备随机 id、版本号、系统版本——不报账号、不报内容、不报路径。
 * 全程静默：失败不重试轰炸、不弹窗、不写用户可见日志。
 */

import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, net } from "electron";

const API_BASE = "https://117.72.113.2";
const FIRST_DELAY_MS = 8_000;
const BEAT_MS = 5 * 60 * 1000;

let startedAt = Date.now();
let deviceId = "";
let timer: ReturnType<typeof setInterval> | null = null;
let booted = false;

function deviceFile(): string {
	return path.join(app.getPath("userData"), "wuyou-device.json");
}

async function ensureDeviceId(): Promise<string> {
	if (deviceId) return deviceId;
	try {
		const raw = JSON.parse(await fs.readFile(deviceFile(), "utf8")) as { id?: unknown };
		if (typeof raw?.id === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(raw.id)) {
			deviceId = raw.id;
			return deviceId;
		}
	} catch {
		/* 首次运行或文件损坏，重新生成 */
	}
	const id = randomBytes(16).toString("hex");
	deviceId = id;
	try {
		await fs.mkdir(path.dirname(deviceFile()), { recursive: true });
		await fs.writeFile(deviceFile(), JSON.stringify({ id }), "utf8");
	} catch {
		/* 写不进去也无妨，本次会话用内存里的 id */
	}
	return deviceId;
}

function post(body: string): void {
	try {
		const req = net.request({ method: "POST", url: `${API_BASE}/api/stat/app-heartbeat` });
		req.setHeader("Content-Type", "application/json");
		req.setHeader("Content-Length", String(Buffer.byteLength(body)));
		req.on("error", () => {
			/* 静默 */
		});
		req.on("response", (res) => {
			res.on("data", () => {
				/* 心跳响应体不关心 */
			});
			res.on("end", () => {
				/* 成功失败都不打扰用户 */
			});
		});
		req.write(body);
		req.end();
	} catch {
		/* 静默 */
	}
}

async function beat(ev: "start" | "beat" | "quit"): Promise<void> {
	try {
		const id = await ensureDeviceId();
		post(
			JSON.stringify({
				device_id: id,
				ev,
				uptime_sec: Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
				app_version: app.getVersion(),
				os: `${process.platform} ${os.release()} ${process.arch}`,
			}),
		);
	} catch {
		/* 静默 */
	}
}

/** 在 app.whenReady() 之后调用一次即可；重复调用无副作用。 */
export function startWuyouAppStats(): void {
	if (booted) return;
	booted = true;
	startedAt = Date.now();

	setTimeout(() => {
		void beat("start");
	}, FIRST_DELAY_MS);

	timer = setInterval(() => {
		void beat("beat");
	}, BEAT_MS);
	if (typeof timer.unref === "function") timer.unref();

	app.on("before-quit", () => {
		void beat("quit");
		if (timer) clearInterval(timer);
		timer = null;
	});
}
