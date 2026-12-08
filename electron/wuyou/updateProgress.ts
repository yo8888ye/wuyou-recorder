import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow } from "electron";

export interface UpdateProgressPayload {
	percent: number;
	transferred: number;
	total: number;
	bytesPerSecond: number;
	done?: boolean;
}

/** 更新下载进度小窗：无边框、居中、置顶、不进任务栏。
 *  下载是 170MB 的安装包，原来只有一个「下载中…」的模态框，用户看不出进度，
 *  容易以为卡死。这里单独开一个轻量窗口，只负责画进度条。 */
const HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
 *{margin:0;padding:0;box-sizing:border-box;-webkit-user-select:none;user-select:none}
 body{background:transparent;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif}
 .card{position:absolute;inset:10px;background:#fff;border-radius:16px;border:1px solid rgba(0,0,0,.06);
   box-shadow:0 18px 40px -12px rgba(15,23,42,.28),0 2px 6px rgba(15,23,42,.08);
   padding:18px 20px;display:flex;flex-direction:column;justify-content:center;gap:12px}
 .row{display:flex;align-items:baseline;justify-content:space-between}
 .t{font-size:13px;font-weight:600;color:#0f172a}
 .p{font-size:13px;font-weight:600;color:#2456E6;font-variant-numeric:tabular-nums}
 .bar{height:8px;border-radius:99px;background:#e8edf7;overflow:hidden}
 .fill{height:100%;width:0%;border-radius:99px;background:linear-gradient(90deg,#3C74F0,#2456E6);
   transition:width .22s ease-out}
 .sub{font-size:11px;color:#8b98ad;font-variant-numeric:tabular-nums}
 .done .p{color:#16a34a}
</style></head><body>
<div class="card" id="card">
  <div class="row"><span class="t" id="title">正在下载更新</span><span class="p" id="pct">0%</span></div>
  <div class="bar"><div class="fill" id="fill"></div></div>
  <div class="sub" id="sub">正在连接更新服务器…</div>
</div>
<script>
const {ipcRenderer}=require("electron");
const fmt=b=>{if(!b)return "0 MB";const mb=b/1048576;return mb>=100?mb.toFixed(0)+" MB":mb.toFixed(1)+" MB"};
ipcRenderer.on("upd-progress",(_e,p)=>{
  const pct=Math.max(0,Math.min(100,p.percent||0));
  document.getElementById("pct").textContent=pct.toFixed(pct>=99.95?0:1)+"%";
  document.getElementById("fill").style.width=pct+"%";
  document.getElementById("sub").textContent=p.done?"下载完成，正在准备安装…"
    :fmt(p.transferred)+" / "+fmt(p.total)+"　"+(p.bytesPerSecond? (p.bytesPerSecond/1048576).toFixed(1)+" MB/s":"");
  if(p.done){document.getElementById("card").classList.add("done");}
});
</script></body></html>`;

let progressWindow: BrowserWindow | null = null;

export function createUpdateProgressWindow(version: string): BrowserWindow {
	if (progressWindow && !progressWindow.isDestroyed()) return progressWindow;
	const win = new BrowserWindow({
		width: 420,
		height: 150,
		frame: false,
		transparent: true,
		resizable: false,
		alwaysOnTop: true,
		skipTaskbar: true,
		fullscreenable: false,
		maximizable: false,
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
		win.webContents.executeJavaScript(
			`document.getElementById("title").textContent = ${JSON.stringify(`正在下载更新 v${version}`)};`,
		).catch(() => {});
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
