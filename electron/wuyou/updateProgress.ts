import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, ipcMain, screen } from "electron";

export interface UpdateProgressPayload {
	percent: number;
	transferred: number;
	total: number;
	bytesPerSecond: number;
	done?: boolean;
}

/** 更新下载进度小窗：无边框、居中、置顶、不进任务栏。
 *  下载是 170MB 的安装包，原来只有一个「下载中…」的模态框，用户看不出进度，
 *  容易以为卡死。这里单独开一个轻量窗口，只负责画进度条。
 *  2026-12-26：加「最小化到胶囊」——下载要几分钟，卡片一直压着置顶会挡住备课，
 *  折叠成右下角一条小胶囊继续显示百分比，点一下还原。 */
const HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
 *{margin:0;padding:0;box-sizing:border-box;-webkit-user-select:none;user-select:none}
 body{background:transparent;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif}
 .card{position:absolute;inset:10px;background:#fff;border-radius:16px;border:1px solid rgba(0,0,0,.06);
   box-shadow:0 18px 40px -12px rgba(15,23,42,.28),0 2px 6px rgba(15,23,42,.08);
   padding:18px 44px 18px 20px;display:flex;flex-direction:column;justify-content:center;gap:12px}
 .row{display:flex;align-items:baseline;justify-content:space-between}
 .t{font-size:13px;font-weight:600;color:#0f172a}
 .p{font-size:13px;font-weight:600;color:#2456E6;font-variant-numeric:tabular-nums}
 .bar{height:8px;border-radius:99px;background:#e8edf7;overflow:hidden}
 .fill{height:100%;width:0%;border-radius:99px;background:linear-gradient(90deg,#3C74F0,#2456E6);
   transition:width .22s ease-out}
 .sub{font-size:11px;color:#8b98ad;font-variant-numeric:tabular-nums}
 .done .p{color:#16a34a}
 .min{position:absolute;top:8px;right:10px;width:22px;height:22px;border:0;border-radius:6px;
   background:transparent;color:#9aa7bd;cursor:pointer;display:grid;place-items:center;transition:background .15s,color .15s}
 .min:hover{background:#eef2fa;color:#2456E6}
 .min svg{display:block}
 /* 胶囊态：只留一条百分比，贴在屏幕右下角不挡操作 */
 .pill{position:absolute;inset:6px;background:#fff;border-radius:13px;border:1px solid rgba(0,0,0,.07);
   box-shadow:0 10px 26px -10px rgba(15,23,42,.3),0 1px 4px rgba(15,23,42,.08);
   display:none;align-items:center;gap:8px;padding:0 12px;cursor:pointer}
 .pill:hover{border-color:rgba(36,86,230,.35)}
 .pill .fillWrap{display:block;flex:1;height:5px;border-radius:99px;background:#e8edf7;overflow:hidden}
 .pill .fillMini{display:block;height:100%;width:0%;border-radius:99px;background:linear-gradient(90deg,#3C74F0,#2456E6);transition:width .22s}
 .pillTxt{font-size:11.5px;font-weight:650;color:#0f172a;font-variant-numeric:tabular-nums;white-space:nowrap}
 .pillTxt b{color:#2456E6;font-weight:700}
 body.mini .card{display:none}
 body.mini .pill{display:flex}
</style></head><body>
<div class="card" id="card">
  <div class="row"><span class="t" id="title">正在下载更新</span><span class="p" id="pct">0%</span></div>
  <div class="bar"><div class="fill" id="fill"></div></div>
  <div class="sub" id="sub">正在连接更新服务器…</div>
  <button class="min" id="minBtn" title="最小化到右下角">
    <svg width="11" height="11" viewBox="0 0 256 256" fill="currentColor"><rect x="32" y="118" width="192" height="20" rx="10"/></svg>
  </button>
</div>
<div class="pill" id="pill" title="点一下还原进度">
  <span class="pillTxt">更新 <b id="pillPct">0%</b></span>
  <span class="fillWrap"><span class="fillMini" id="fillMini"></span></span>
</div>
<script>
const {ipcRenderer}=require("electron");
const fmt=b=>{if(!b)return "0 MB";const mb=b/1048576;return mb>=100?mb.toFixed(0)+" MB":mb.toFixed(1)+" MB"};
document.getElementById("minBtn").addEventListener("click",()=>ipcRenderer.send("upd-minimize"));
document.getElementById("pill").addEventListener("click",()=>ipcRenderer.send("upd-restore"));
ipcRenderer.on("upd-progress",(_e,p)=>{
  const pct=Math.max(0,Math.min(100,p.percent||0));
  const txt=pct.toFixed(pct>=99.95?0:1)+"%";
  document.getElementById("pct").textContent=txt;
  document.getElementById("pillPct").textContent=txt;
  document.getElementById("fill").style.width=pct+"%";
  document.getElementById("fillMini").style.width=pct+"%";
  document.getElementById("sub").textContent=p.done?"下载完成，正在准备安装…"
    :fmt(p.transferred)+" / "+fmt(p.total)+"　"+(p.bytesPerSecond? (p.bytesPerSecond/1048576).toFixed(1)+" MB/s":"");
  if(p.done){document.getElementById("card").classList.add("done");}
});
</script></body></html>`;

const CARD_W = 420;
const CARD_H = 150;
const PILL_W = 176;
const PILL_H = 46;

let progressWindow: BrowserWindow | null = null;

export function createUpdateProgressWindow(version: string): BrowserWindow {
	if (progressWindow && !progressWindow.isDestroyed()) return progressWindow;
	const win = new BrowserWindow({
		width: CARD_W,
		height: CARD_H,
		frame: false,
		transparent: true,
		resizable: false,
		alwaysOnTop: true,
		skipTaskbar: true,
		fullscreenable: false,
		maximizable: false,
		// 仍是系统级「不可最小化」：minimize() 对一个 skipTaskbar 的置顶窗等于人间蒸发，
		// 收起来就没地方点回来了。这里的最小化是自己折叠成右下角胶囊。
		minimizable: false,
		show: false,
		webPreferences: {
			nodeIntegration: true,
			contextIsolation: false,
			sandbox: false,
		},
	});
	win.setMenu(null);
	win.webContents.on("did-finish-load", () => {
		win.webContents
			.executeJavaScript(
				`document.getElementById("title").textContent = ${JSON.stringify(`正在下载更新 v${version}`)};`,
			)
			.catch(() => {});
	});
	// 落盘再 loadFile：data: URL 是不透明来源，renderer 里拿不到 require("electron")，
	// 进度事件就发不进来了。
	const htmlPath = path.join(app.getPath("temp"), "wuyou-update-progress.html");
	fs.writeFileSync(htmlPath, HTML, "utf8");
	void win.loadFile(htmlPath);
	win.once("ready-to-show", () => win.show());
	win.on("closed", () => {
		progressWindow = null;
	});
	progressWindow = win;
	return win;
}

let ipcBound = false;

/** 折叠 / 还原。折叠后贴到当前屏幕工作区右下角，继续置顶但只剩一条百分比。 */
export function bindUpdateProgressIpc(): void {
	if (ipcBound) return;
	ipcBound = true;
	ipcMain.on("upd-minimize", () => {
		const win = progressWindow;
		if (!win || win.isDestroyed()) return;
		const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
		win.setSize(PILL_W, PILL_H);
		win.setPosition(area.x + area.width - PILL_W - 16, area.y + area.height - PILL_H - 16);
		win.webContents.executeJavaScript('document.body.classList.add("mini")').catch(() => {});
	});
	ipcMain.on("upd-restore", () => {
		const win = progressWindow;
		if (!win || win.isDestroyed()) return;
		const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
		win.webContents.executeJavaScript('document.body.classList.remove("mini")').catch(() => {});
		win.setSize(CARD_W, CARD_H);
		win.setPosition(
			Math.round(area.x + (area.width - CARD_W) / 2),
			Math.round(area.y + (area.height - CARD_H) / 2),
		);
	});
}

let closeTimer: NodeJS.Timeout | null = null;

export function sendUpdateProgress(payload: UpdateProgressPayload): void {
	const win = progressWindow;
	if (!win || win.isDestroyed()) return;
	win.webContents.send("upd-progress", payload);
	// 100% 之后自动收起：这个窗口是置顶的，留着会盖住「重启安装」的系统弹窗，
	// 用户只能看到一条满格的进度条，点什么都没反应。
	if (payload.done) {
		if (closeTimer) clearTimeout(closeTimer);
		closeTimer = setTimeout(() => {
			closeTimer = null;
			closeUpdateProgressWindow();
		}, 450);
	}
}

export function closeUpdateProgressWindow(): void {
	if (closeTimer) {
		clearTimeout(closeTimer);
		closeTimer = null;
	}
	const win = progressWindow;
	progressWindow = null;
	if (win && !win.isDestroyed()) win.destroy();
}
