import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, ipcMain, net, session, shell } from "electron";

const API_BASE = "https://117.72.113.2";
// 开发/沙箱环境走系统代理；终端用户直连则自动跳过
const PROXY = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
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

// 更新源 / 接口都在自签证书的自有服务器上（CN=117.72.113.2，2029-02-20 到期）。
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
			if (req.hostname === "117.72.113.2" || req.hostname === "127.0.0.1" || req.hostname === "localhost") {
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
		return { ok: false, status: data.status, data: data.json, error: d?.detail || d?.message || `HTTP ${data.status}` };
	}
	return { ok: true, data: data.json };
}

const LOGIN_HTML = /* html */ `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<style>
*{box-sizing:border-box;margin:0}
html,body{height:100%}
body{margin:0;background:transparent;font:14px/1.6 -apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#12213F}
.shell{position:fixed;inset:0;display:flex;border-radius:18px;overflow:hidden;
  box-shadow:0 40px 80px -28px rgba(10,25,60,.45),0 2px 0 rgba(255,255,255,.6) inset;
  border:1px solid rgba(16,40,92,.12);background:#F6F8FE}
/* ---------- 左侧舞台 ---------- */
.stage{position:relative;width:214px;flex:none;padding:26px 22px 22px;color:#fff;overflow:hidden;
  background:radial-gradient(120% 80% at 100% 0%,#2A56C8 0%,#15327A 55%,#0A1737 100%);
  -webkit-app-region:drag}
.grid{position:absolute;inset:0;opacity:.16;
  background-image:linear-gradient(rgba(255,255,255,.14) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.14) 1px,transparent 1px);
  background-size:22px 22px;mask-image:linear-gradient(180deg,transparent,#000 30%,#000 70%,transparent)}
.brand{position:relative;display:flex;align-items:center;gap:9px;-webkit-app-region:no-drag}
.brand .mark{width:30px;height:30px;flex:none}
.brand b{font-size:14.5px;font-weight:700;letter-spacing:.4px}
.brand small{display:block;font-size:10.5px;color:#A9BFEA;letter-spacing:1.6px;text-transform:uppercase}
.diagram{position:relative;margin:34px auto 0;width:168px;height:168px}
.kicker{position:relative;margin-top:26px;font-size:12.5px;color:#C9D8F6;line-height:1.75}
.kicker em{font-style:normal;color:#fff;font-weight:600}
.caps{position:relative;margin-top:auto;padding-top:14px;border-top:1px solid rgba(255,255,255,.1);font-size:10.5px;letter-spacing:.8px;color:#9FB6E4}
.stage{display:flex;flex-direction:column}
/* ---------- 右侧表单 ---------- */
.pane{flex:1;min-width:0;padding:34px 32px 20px;display:flex;flex-direction:column;background:linear-gradient(180deg,#FFFFFF 0%,#F6F8FE 100%)}
.close{position:absolute;top:12px;right:12px;width:26px;height:26px;border:0;border-radius:8px;background:rgba(255,255,255,.14);color:#fff;cursor:pointer;-webkit-app-region:no-drag;z-index:5}
.close:hover{background:#E5484D}
.pane h1{font-size:28px;font-weight:700;letter-spacing:0;color:#0E1E3E;line-height:1.3}
.pane .sub{margin-top:6px;font-size:12.5px;color:#78889F}
form{margin-top:26px}
.fld{margin-bottom:15px}
.fld label{display:flex;justify-content:space-between;align-items:baseline;font-size:11.5px;color:#5D6C86;letter-spacing:.4px;margin-bottom:6px}
.fld input{width:100%;height:44px;border:1px solid #DCE4F3;border-radius:10px;padding:0 13px;font-size:14px;color:#12213F;outline:none;background:#FBFCFE;transition:border-color .18s,box-shadow .18s,background .18s}
.fld input::placeholder{color:#A7B3C7}
.fld input:focus{border-color:#2456E6;background:#fff;box-shadow:0 0 0 3px rgba(36,86,230,.13)}
.fld input:hover{border-color:#C3D0E8}
a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid #2456E6;outline-offset:2px}
.fld .eye{position:absolute;right:10px;top:31px;border:0;background:none;color:#8595AD;cursor:pointer;font-size:11.5px;padding:4px 6px;border-radius:6px}
.fld{position:relative}
.go{width:100%;height:46px;border:0;border-radius:10px;margin-top:6px;color:#fff;font-size:15px;font-weight:700;cursor:pointer;
  background:linear-gradient(180deg,#3C74F0,#2456E6);box-shadow:0 12px 24px -10px rgba(36,86,230,.55);transition:transform .16s,box-shadow .16s}
.go:hover{transform:translateY(-1px);box-shadow:0 16px 30px -12px rgba(36,86,230,.6)}
.go:disabled{opacity:.65;cursor:default;transform:none}
.shake{animation:sh .38s ease}
@keyframes sh{0%,100%{transform:translateX(0)}25%{transform:translateX(-4px)}55%{transform:translateX(3px)}80%{transform:translateX(-2px)}}
.err{min-height:18px;font-size:12.5px;color:#D93B3B;margin-top:2px}
.alt{margin-top:16px;font-size:12.5px;color:#78889F;text-align:center}
.alt a{color:#2456E6;text-decoration:none;cursor:pointer}
.divider{display:flex;align-items:center;gap:10px;margin:22px 0 0;color:#9AA8BE;font-size:11px}
.divider i{flex:1;height:1px;background:#E4EAF6}
.trust{margin-top:14px;font-size:11.5px;color:#8E9CB2;line-height:1.7;text-align:center}
.foot{margin-top:auto;display:flex;justify-content:space-between;align-items:center;font-size:11px;color:#9AA8BE;padding-top:14px;border-top:1px solid #EDF1F9}
.foot .ok{display:flex;align-items:center;gap:6px;color:#5C7BA8}
.foot .dot{width:6px;height:6px;border-radius:50%;background:#2FA36B;box-shadow:0 0 0 3px rgba(47,163,107,.14)}
</style></head><body>
<div class="shell">
  <aside class="stage">
    <div class="grid"></div>
    <button class="close" id="x" aria-label="关闭">✕</button>
    <div class="brand">
      <svg class="mark" viewBox="0 0 32 32" fill="none" aria-hidden>
        <rect x="1" y="1" width="13" height="13" rx="4" fill="#fff" opacity=".95"/>
        <rect x="18" y="1" width="13" height="13" rx="4" fill="#fff" opacity=".72"/>
        <rect x="1" y="18" width="13" height="13" rx="4" fill="#fff" opacity=".72"/>
        <rect x="18" y="18" width="13" height="13" rx="4" fill="#fff" opacity=".95"/>
      </svg>
      <div><b>无忧备课·录课</b><small>Recorder</small></div>
    </div>
    <svg class="diagram" viewBox="0 0 168 168" aria-hidden>
      <circle cx="84" cy="84" r="62" stroke="rgba(255,255,255,.18)" stroke-width="1"/>
      <circle cx="84" cy="84" r="46" stroke="rgba(255,255,255,.5)" stroke-width="1.2"/>
      <polygon points="84,26 137,118 31,118" stroke="#fff" stroke-width="1.4" fill="none" opacity=".9"/>
      <line x1="84" y1="26" x2="84" y2="118" stroke="rgba(255,255,255,.28)" stroke-width="1" stroke-dasharray="5 5"/>
      <line x1="84" y1="118" x2="31" y2="118" stroke="rgba(255,255,255,.16)" stroke-width="1"/>
      <circle cx="84" cy="26" r="3.4" fill="#fff"/>
      <circle cx="137" cy="118" r="3.4" fill="#fff"/>
      <circle cx="31" cy="118" r="3.4" fill="#fff"/>
      <circle cx="84" cy="84" r="3.4" fill="#8FB4FF"/>
    </svg>
    <div class="kicker">把一节课录成<em>一条干净的片子</em><br>屏幕、人像、字幕实时合成</div>
    <div class="caps">屏幕 · 人像抠绿 · 字幕剪辑</div>
  </aside>
  <main class="pane">
    <h1>登录</h1>
    <p class="sub">用网页端同一个账号进入录课工作台</p>
    <form id="f" novalidate>
      <div class="fld"><label for="email">邮箱</label>
        <input id="email" type="email" placeholder="you@example.com" autocomplete="username"></div>
      <div class="fld"><label for="pwd">密码 <button type="button" class="eye" id="eye">显示</button></label>
        <input id="pwd" type="password" placeholder="••••••" autocomplete="current-password"></div>
      <div class="err" id="err"></div>
      <button class="go" id="go" type="submit">登录</button>
    </form>
    <p class="alt">还没有账号？<a id="reg">先在网页端注册</a>，再回来登录</p>
    <div class="divider"><i></i>会员账号 · 与网页端同步<i></i></div>
    <p class="trust">登录后自动读取网站后台配置的 AI 接口与会员权益</p>
    <div class="foot"><span class="ok"><span class="dot"></span>在线验证</span><span>© 2026 无忧备课</span></div>
  </main>
</div>
<script>
const { ipcRenderer } = require('electron');
const $ = (id) => document.getElementById(id);
const shake = () => { const f=$('f'); f.classList.add('shake'); setTimeout(()=>f.classList.remove('shake'),420); };
const err = (m) => { $('err').textContent = m || ''; if (m) shake(); };
$('x').onclick = () => ipcRenderer.invoke('wuyou:quit');
$('reg').onclick = () => ipcRenderer.invoke('wuyou:openRecharge');
$('eye').onclick = () => {
  const p = $('pwd'); const show = p.type === 'password';
  p.type = show ? 'text' : 'password'; $('eye').textContent = show ? '隐藏' : '显示';
};
$('f').onsubmit = async (e) => {
  e.preventDefault();
  const email = $('email').value.trim(), password = $('pwd').value;
  if (!email || !password) return err('请填写邮箱和密码');
  $('go').disabled = true; err('');
  const r = await ipcRenderer.invoke('wuyou:login', { email, password });
  if (!r.ok) { $('go').disabled = false; return err(r.error || '登录失败'); }
  $('go').textContent = '正在进入…';
  await ipcRenderer.invoke('wuyou:done');
};
(async () => {
  const chk = await ipcRenderer.invoke('wuyou:skipIfLoggedIn');
  if (chk && chk.ok) await ipcRenderer.invoke('wuyou:done');
})();
</script>
</body></html>`

let loginWin: BrowserWindow | null = null;
let loginHandlersBound = false;

export function closeWuyouLogin() {
	if (loginWin && !loginWin.isDestroyed()) loginWin.destroy();
	loginWin = null;
}

export function ensureWuyouAuth(): Promise<boolean> {
	trustOurServer();
	// 已登录且 token 仍然有效：不再弹登录/会员卡窗口，直接进主界面
	const cached = readWuyouSession().token;
	if (cached) {
		return wuyouApi("/api/member/status", { token: cached }).then((r) => {
			if (r.ok) return true;
			return openLoginWindow();
		});
	}
	return openLoginWindow();
}

function openLoginWindow(): Promise<boolean> {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (ok: boolean) => {
			if (settled) return;
			settled = true;
			resolve(ok);
			if (ok) {
				// 先留着登录窗，等主窗口创建完再关，避免 window-all-closed 触发退出
				if (loginWin && !loginWin.isDestroyed()) loginWin.hide();
			} else if (loginWin && !loginWin.isDestroyed()) {
				loginWin.destroy();
				loginWin = null;
			}
		};

		if (!loginHandlersBound) {
			loginHandlersBound = true;
			ipcMain.handle("wuyou:login", async (_e, { email, password }) => {
				const r = await wuyouApi("/api/auth/login", { method: "POST", body: { email, password } });
				if (r.ok) {
					const d = r.data as { token?: string; nickname?: string };
					writeSession({ token: d?.token, email, nickname: d?.nickname });
				}
				return r;
			});
			ipcMain.handle("wuyou:session", async () => readWuyouSession());
			// wuyou:logout 由 registerWuyouAccountIpc 全局注册（编辑器菜单也要用）
			ipcMain.handle("wuyou:status", async () => {
				const { token } = readWuyouSession();
				if (!token) return { ok: false, error: "未登录" };
				return wuyouApi("/api/member/status", { token });
			});
			ipcMain.handle("wuyou:done", async () => {
				finish(true);
				return { ok: true };
			});
			ipcMain.handle("wuyou:quit", async () => {
				finish(false);
				return { ok: true };
			});
			ipcMain.handle("wuyou:openRecharge", async () => {
				void shell.openExternal(API_BASE);
				return { ok: true };
			});
			ipcMain.handle("wuyou:skipIfLoggedIn", async () => {
				const { token } = readWuyouSession();
				if (!token) return { ok: false };
				const r = await wuyouApi("/api/member/status", { token });
				return { ok: r.ok, status: r.data };
			});
		}

		loginWin = new BrowserWindow({
			width: 560,
			height: 648,
			resizable: false,
			frame: false,
			transparent: true,
			show: false,
			title: "无忧备课·录课 · 登录",
			webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
		});
		void loginWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(LOGIN_HTML));
		loginWin.once("ready-to-show", () => loginWin?.show());
		loginWin.on("closed", () => {
			loginWin = null;
			finish(false);
		});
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
