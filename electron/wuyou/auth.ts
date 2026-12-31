import fs from "node:fs";
import path from "node:path";
import { app, ipcMain, net, session, shell } from "electron";

const API_BASE = "https://51bk.net";
// 开发/沙箱环境走系统代理；终端用户直连则自动跳过
const PROXY =
	process.env.HTTPS_PROXY ||
	process.env.https_proxy ||
	process.env.HTTP_PROXY ||
	process.env.http_proxy;
if (PROXY) {
	try {
		const u = new URL(PROXY.includes("://") ? PROXY : `http://${PROXY}`);
		app.commandLine.appendSwitch("proxy-server", `${u.hostname}:${u.port || 8080}`);
		if (u.username) {
			const user = decodeURIComponent(u.username);
			const pass = decodeURIComponent(u.password || "");
			app.on("login", (event, _wc, _req, authInfo, callback) => {
				if (authInfo.isProxy) {
					event.preventDefault();
					callback(user, pass);
				}
			});
		}
	} catch {
		/* ignore */
	}
} else {
	// 桌面环境里可能残留不可用的系统代理配置，直连走系统解析
	app.commandLine.appendSwitch("no-proxy-server");
}

// 2027-01-01 全部接口改走 https://51bk.net（Let's Encrypt 正式证书，系统信任链直接过）。
// 原因：京东云 ALB 把 IP 直连的证书换成了自己的 default.domain（2027-12-31 到期），
// 下面钉的自签证书指纹随之失效，3.5.59 的心跳/登录/更新检查全部静默失败。
// IP 直连与 SPKI 钉保留为兜底，正常路径已不再依赖它。
// electron-updater 走 net 模块，不认 session.setCertificateVerifyProc，只会抛
// net::ERR_CERT_AUTHORITY_INVALID，所以用 SPKI 钉只对这张证书放宽校验：
// 其余域名照常走系统证书链。换证书后必须同步更新这里的指纹。
const WUYOU_CERT_SPKI_SHA256 = "2Fy0LYTqRYCkoPlzhK8xYtIaDmpcdwPC/1ZZgDhQ74c=";
try {
	app.commandLine.appendSwitch("ignore-certificate-errors-spki-list", WUYOU_CERT_SPKI_SHA256);
} catch {
	/* ignore */
}

app.on("certificate-error", (event, _wc, url, _error, _cert, callback) => {
	try {
		const hostname = new URL(url).hostname;
		// 我们的自签证书服务器与「手机连接」的回环服务：只放宽这两个，其余照系统校验。
		if (hostname === "117.72.113.2" || hostname === "127.0.0.1" || hostname === "localhost") {
			event.preventDefault();
			callback(true);
			return;
		}
	} catch {
		/* ignore */
	}
	callback(false);
});

function trustOurServer() {
	// 只对我们自己的服务器放宽证书校验（自签证书），其它域名照系统校验
	try {
		session.defaultSession.setCertificateVerifyProc((req, callback) => {
			if (
				req.hostname === "117.72.113.2" ||
				req.hostname === "127.0.0.1" ||
				req.hostname === "localhost"
			) {
				callback(0);
				return;
			}
			callback(-3);
		});
	} catch {
		/* ignore */
	}
}

const sessionFile = () => path.join(app.getPath("userData"), "wuyou-session.json");

export function readWuyouSession(): { token?: string; email?: string; nickname?: string } {
	try {
		return JSON.parse(fs.readFileSync(sessionFile(), "utf8"));
	} catch {
		return {};
	}
}
function writeSession(o: unknown) {
	try {
		fs.writeFileSync(sessionFile(), JSON.stringify(o));
	} catch {
		/* ignore */
	}
}

export type ApiResult = { ok: boolean; status?: number; data?: unknown; error?: string };

export async function wuyouApi(
	p: string,
	opt: { method?: string; body?: unknown; token?: string } = {},
): Promise<ApiResult> {
	const data = await new Promise<{ status: number; json: unknown }>((resolve, reject) => {
		const req = net.request({ method: opt.method || "GET", url: API_BASE + p });
		req.setHeader("Content-Type", "application/json");
		if (opt.token) req.setHeader("Authorization", `Bearer ${opt.token}`);
		req.on("response", (res) => {
			let body = "";
			res.on("data", (c) => {
				body += c.toString();
			});
			res.on("end", () => {
				try {
					resolve({ status: res.statusCode, json: body ? JSON.parse(body) : {} });
				} catch {
					resolve({ status: res.statusCode, json: {} });
				}
			});
		});
		req.on("error", (e) => reject(e));
		if (opt.body) req.write(JSON.stringify(opt.body));
		req.end();
	});
	if (data.status < 200 || data.status >= 300) {
		const d = data.json as { detail?: string; message?: string } | null;
		return {
			ok: false,
			status: data.status,
			data: data.json,
			error: d?.detail || d?.message || `HTTP ${data.status}`,
		};
	}
	return { ok: true, data: data.json };
}

// 3.5.36：不再单独开一个登录窗口。
// 打开软件先把编辑器界面建出来，未登录时由渲染层在主界面之上弹一张登录卡
// （src/components/ai-edition/v4/LoginDialog.tsx）。主进程这边只剩两件事：
//   1) 回答「本地有没有仍然有效的会话」——不弹窗、不打断用户；
//   2) 提供登录与会员状态这几个 IPC。
/** 只查本地 token 还管不管用，全程不创建任何窗口。 */
export async function hasValidWuyouSession(): Promise<boolean> {
	trustOurServer();
	const cached = readWuyouSession().token;
	if (!cached) return false;
	const r = await wuyouApi("/api/member/status", { token: cached });
	return r.ok;
}

let loginHandlersBound = false;

/** 登录相关 IPC。
 *  onLoggedIn 由主进程传入（登录成功后同步本站「AI 接口池」配置），这里不直接
 *  import syncWuyouCloudLlm —— cloudLlm.ts 反过来 import 本文件的 readWuyouSession，
 *  直接引用会形成 auth ↔ cloudLlm 的循环。 */
export function registerWuyouLoginIpc(
	opts: { onLoggedIn?: () => Promise<void> | void } = {},
): void {
	if (loginHandlersBound) return;
	loginHandlersBound = true;
	trustOurServer();
	const onLoggedIn = opts.onLoggedIn;
	ipcMain.handle("wuyou:login", async (_e, payload: { email?: string; password?: string }) => {
		const email = (payload?.email ?? "").trim();
		const password = payload?.password ?? "";
		if (!email || !password) return { ok: false, error: "请填写邮箱和密码" };
		const r = await wuyouApi("/api/auth/login", { method: "POST", body: { email, password } });
		if (!r.ok) return { ok: false, error: r.error ?? "登录失败，请检查邮箱和密码" };
		const d = r.data as { token?: string; nickname?: string } | null;
		if (!d?.token) return { ok: false, error: "登录接口没有返回 token" };
		writeSession({ token: d.token, email, nickname: d.nickname });
		try {
			await onLoggedIn?.();
		} catch {
			/* 配置同步失败不阻断登录 */
		}
		return { ok: true, email, nickname: d.nickname ?? "" };
	});
	ipcMain.handle("wuyou:session", async () => readWuyouSession());
	ipcMain.handle("wuyou:openRecharge", async () => {
		void shell.openExternal(API_BASE);
		return { ok: true };
	});
}

let accountHandlersBound = false;

/**
 * 编辑器主界面也要用到的账号能力（菜单里的登录 / 退出、后台 AI 接口配置）。
 * 与登录窗分开注册：登录窗只在未登录时创建，主界面必须先有这些 handler。
 * 2026-12-07：AI 接口统一走网站后台「AI 接口池」，桌面端只取配置与代理地址。
 */
export function registerWuyouAccountIpc(opts: { restart?: () => void } = {}): void {
	if (accountHandlersBound) return;
	accountHandlersBound = true;
	const restart = () => {
		if (opts.restart) {
			opts.restart();
			return;
		}
		app.relaunch();
		app.exit(0);
	};
	trustOurServer();
	ipcMain.handle("wuyou:account", async () => {
		const s = readWuyouSession();
		if (!s.token) return { ok: false, loggedIn: false };
		const r = await wuyouApi("/api/member/status", { token: s.token });
		const d = (r.data ?? {}) as { level?: string; days_left?: number; expires_at?: string };
		return {
			ok: true,
			loggedIn: true,
			email: s.email ?? "",
			nickname: s.nickname ?? "",
			level: d.level ?? "",
			daysLeft: d.days_left ?? null,
			expiresAt: d.expires_at ?? "",
		};
	});
	ipcMain.handle("wuyou:ai-config", async () => {
		const { token } = readWuyouSession();
		if (!token) return { ok: false, error: "未登录" };
		const r = await wuyouApi("/api/ai/client-config", { token });
		return r.ok ? { ok: true, data: r.data } : { ok: false, error: r.error ?? "读取失败" };
	});
	ipcMain.handle("wuyou:logout", async () => {
		writeSession({});
		// 不再 kill 进程再拉起：主进程原地关窗 → 弹登录 → 重新建编辑器，用户不会看到「窗口消失」
		setTimeout(() => restart(), 150);
		return { ok: true };
	});
	ipcMain.handle("wuyou:show-login", async () => {
		writeSession({});
		setTimeout(() => restart(), 150);
		return { ok: true };
	});
	ipcMain.handle("wuyou:open-member", async () => {
		void shell.openExternal(API_BASE + "/member");
		return { ok: true };
	});
}
