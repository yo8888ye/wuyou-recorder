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

app.on("certificate-error", (event, _wc, url, _error, _cert, callback) => {
	try {
		if (new URL(url).hostname === "117.72.113.2") {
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
			if (req.hostname === "117.72.113.2") {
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
[hidden]{display:none!important}
body{background:transparent;font:14px/1.6 -apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#22314F}
.card{position:fixed;inset:0;border-radius:18px;overflow:hidden;background:#fff;border:1px solid rgba(16,40,92,.14);
  box-shadow:0 24px 60px rgba(10,24,56,.28);display:flex;flex-direction:column}
.hd{position:relative;padding:26px 30px 22px;background:linear-gradient(160deg,#1B3F9E,#0F2350);color:#fff;-webkit-app-region:drag}
.hd h1{font-size:19px;letter-spacing:.5px;display:flex;align-items:center;gap:10px}
.dot{width:30px;height:30px;border-radius:9px;background:linear-gradient(160deg,#7EA8FF,#3C74F0);display:grid;place-items:center;font-size:15px;font-weight:800}
.hd p{margin:8px 0 0;font-size:12.5px;color:#C3D4F6;letter-spacing:.3px}
.close{position:absolute;top:14px;right:14px;width:26px;height:26px;border:0;border-radius:8px;background:rgba(255,255,255,.16);color:#fff;cursor:pointer;-webkit-app-region:no-drag}
.close:hover{background:rgba(229,72,77,.9)}
.bd{padding:24px 30px 18px;flex:1;display:flex;flex-direction:column}
label{display:block;font-size:12px;color:#5D6A82;margin:0 0 6px}
input{width:100%;height:42px;border:1px solid #DCE4F3;border-radius:11px;padding:0 12px;font-size:14px;outline:none;background:#F8FAFF}
input:focus{border-color:#3C74F0;background:#fff;box-shadow:0 0 0 3px rgba(60,116,240,.14)}
.fld{margin-bottom:14px}
.err{color:#D93B3B;font-size:12.5px;min-height:18px}
button.main{width:100%;height:44px;border:0;border-radius:11px;background:linear-gradient(180deg,#3C74F0,#2456E6);color:#fff;font-size:15px;font-weight:700;cursor:pointer;box-shadow:0 10px 22px rgba(36,86,230,.24);margin-top:6px}
button.main:disabled{opacity:.6;cursor:default}
.tip{margin-top:14px;font-size:12px;color:#8190A8;text-align:center}
.mb{margin-top:6px;border:1px solid #E4ECFA;border-radius:14px;padding:16px;background:linear-gradient(180deg,#F7FAFF,#fff)}
.mb .row{display:flex;gap:18px}
.mb b{display:block;font-size:22px;color:#12275E}
.mb span{font-size:11.5px;color:#7A88A0}
.badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700}
.on{background:#E7F6EE;color:#12874A}.off{background:#FDECEC;color:#C23B3B}
.link{color:#2456E6;cursor:pointer;text-decoration:none}
.ft{padding:12px 30px 18px;border-top:1px solid #EEF2FA;font-size:11.5px;color:#93A0B6;display:flex;justify-content:space-between}
</style></head><body>
<div class="card">
  <div class="hd"><button class="close" id="x">✕</button>
    <h1><span class="dot">无</span>无忧录课</h1>
    <p>PPT 放映录制 · 人像抠绿 · 字幕剪辑　|　账号与网页端通用</p></div>
  <div class="bd" id="form">
    <div class="fld"><label>邮箱</label><input id="email" placeholder="you@example.com" autocomplete="username"></div>
    <div class="fld"><label>密码</label><input id="pwd" type="password" placeholder="••••••" autocomplete="current-password"></div>
    <div class="err" id="err"></div>
    <button class="main" id="go">登录</button>
    <div class="tip">还没有账号？在<a class="link" id="reg">网页端注册</a>后回来登录。</div>
  </div>
  <div class="bd" id="done" hidden>
    <div class="mb"><div style="display:flex;align-items:center;justify-content:space-between">
      <div><span>当前账号</span><b style="font-size:15px" id="who">—</b></div><span class="badge" id="bg">—</span></div>
      <div class="row" style="margin-top:14px"><div><b id="days">—</b><span>剩余天数</span></div>
        <div><b id="exp" style="font-size:14px;padding-top:5px">—</b><span>到期日</span></div></div></div>
    <button class="main" id="enter" style="margin-top:20px">开始录课</button>
    <div class="tip"><a class="link" id="recharge">充值 / 续费</a>　·　<a class="link" id="out">退出登录</a></div>
  </div>
  <div class="ft"><span>无忧备课通 · 桌面录制器</span><span id="ver">v0.3.0</span></div>
</div>
<script>
const { ipcRenderer } = require('electron');
const $ = (id) => document.getElementById(id);
const err = (m) => ($('err').textContent = m || '');
document.getElementById('x').onclick = () => ipcRenderer.invoke('wuyou:quit');
$('reg').onclick = () => ipcRenderer.invoke('wuyou:openRecharge');
async function showMember(st) {
  $('form').hidden = true; $('done').hidden = false;
  const s = await ipcRenderer.invoke('wuyou:session');
  $('who').textContent = s.nickname || s.email || '已登录';
  const on = !!(st && st.is_member);
  $('bg').className = 'badge ' + (on ? 'on' : 'off');
  $('bg').textContent = on ? (st.level || '会员') : '未开通';
  $('days').textContent = on ? String(st.days_left ?? '—') : '0';
  $('exp').textContent = on ? String(st.expires_at || '—').slice(0, 10) : '未开通';
}
$('go').onclick = async () => {
  const email = $('email').value.trim(), password = $('pwd').value;
  if (!email || !password) return err('请填写邮箱和密码');
  $('go').disabled = true; err('');
  const r = await ipcRenderer.invoke('wuyou:login', { email, password });
  $('go').disabled = false;
  if (!r.ok) return err(r.error || '登录失败');
  const s = await ipcRenderer.invoke('wuyou:status');
  await showMember(s.ok ? s.data : null);
};
$('pwd').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('go').click(); });
$('enter').onclick = () => ipcRenderer.invoke('wuyou:done');
$('recharge').onclick = () => ipcRenderer.invoke('wuyou:openRecharge');
$('out').onclick = async () => { await ipcRenderer.invoke('wuyou:logout'); location.reload(); };
fetch('https://117.72.113.2/api/site/brand').then(r => r.json()).then((d) => {
  const u = d.logo_url || d.logo_dark_url; if (!u) return;
  const el = document.querySelector('.dot'); if (!el) return;
  const full = u.startsWith('http') ? u : 'https://117.72.113.2' + u;
  el.style.background = '#fff';
  el.innerHTML = '<img src="' + full + '" style="width:22px;height:22px" alt="">';
}).catch(() => {});
(async () => {
  const chk = await ipcRenderer.invoke('wuyou:skipIfLoggedIn');
  if (chk && chk.ok) await showMember(chk.status);
})();
</script></body></html>`;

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
			title: "无忧录课 · 登录",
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
export function registerWuyouAccountIpc(): void {
	if (accountHandlersBound) return;
	accountHandlersBound = true;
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
		setTimeout(() => {
			app.relaunch();
			app.exit(0);
		}, 200);
		return { ok: true };
	});
	ipcMain.handle("wuyou:show-login", async () => {
		writeSession({});
		setTimeout(() => {
			app.relaunch();
			app.exit(0);
		}, 200);
		return { ok: true };
	});
}
