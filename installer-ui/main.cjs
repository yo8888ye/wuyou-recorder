// 无忧录课 · 自绘安装器外壳（主进程）
// 职责：无边框圆角窗口、路径选择、提权执行静默 NSIS 安装、进度回传。
// 真实安装仍交给 NSIS 包（/S /D=），因此安装结果、注册表项、卸载器、
// electron-updater 的 latest.yml 链路与旧版完全一致 —— 只有外观换了。
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');

const DEV = process.argv.includes('--dev');
const PRODUCT = '无忧录课';
const DEFAULT_DIR = 'C:\\Program Files\\WuyouBeike\\Recorder';
const EXPECTED_BYTES = 560 * 1024 * 1024; // 与安装包实际占用一致（560 MB）

let win = null;
let installing = false;
let installChild = null;

function payloadPath() {
  // 打包后：resources/payload/WuyouBeike.Setup.<ver>-x64.exe（由 CI 注入）
  const dirs = [
    path.join(process.resourcesPath || '', 'payload'),
    path.join(__dirname, 'payload'),
  ];
  for (const d of dirs) {
    try {
      const f = fs.readdirSync(d).find((n) => /^WuyouBeike\.Setup\..*x64\.exe$/i.test(n));
      if (f) return path.join(d, f);
    } catch {}
  }
  return null;
}

// 版本一律从载荷文件名里读，读不到就如实说「未知」，绝不写死一个数字：
// 写死过一次 3.5.26，结果载荷已经是 3.5.27 时界面照样印 3.5.26，看上去像装错了版本。
function payloadVersion() {
  const p = payloadPath();
  const m = p && path.basename(p).match(/Setup\.([\d.]+)-/);
  return m ? m[1] : '';
}

/** 载荷的实际体积（MB），界面用它代替写死的 161。 */
function payloadMegabytes() {
  const p = payloadPath();
  try {
    return p ? Math.round(fs.statSync(p).size / (1024 * 1024)) : 0;
  } catch {
    return 0;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 720,
    height: 520,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const pageArg = process.argv.find((a) => a.startsWith('--p='));
  const demo = process.argv.includes('--demo');
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), {
    query: { p: pageArg ? pageArg.slice(4) : '1', demo: demo ? '1' : '0' },
  });
  win.once('ready-to-show', () => win.show());
}

app.whenReady().then(() => {
  createWindow();
  ipcMain.handle('bootstrap', () => ({
    dir: DEFAULT_DIR,
    version: payloadVersion(),
    payloadMb: payloadMegabytes(),
    payload: payloadPath(),
    dev: DEV,
  }));
  ipcMain.handle('pick-dir', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择安装位置',
      defaultPath: DEFAULT_DIR,
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '装到这里',
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('win-action', (_e, a) => {
    if (a === 'min') win.minimize();
    if (a === 'close') app.quit();
  });
  ipcMain.handle('open-target', (_e, p) => shell.openPath(p));
  ipcMain.handle('open-app', (_e, p) => shell.openPath(path.join(p, 'WuyouBeike.exe')));
  ipcMain.handle('start-install', (_e, dir) => startInstall(dir));
  ipcMain.handle('cancel-install', () => {
    if (installChild) { try { installChild.kill(); } catch {} }
    installing = false;
    return true;
  });
});

function sendPhase(text) {
  win && win.webContents.send('install-phase', { text });
}

function sleepMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

function appProcessCount() {
  const r = spawnSync('tasklist.exe', ['/FI', 'IMAGENAME eq WuyouBeike.exe', '/NH'], {
    windowsHide: true,
    encoding: 'utf8',
  });
  if (r.error || r.status !== 0) return 0;
  return (r.stdout || '').split('\n').filter((l) => /WuyouBeike\.exe/i.test(l)).length;
}

// 旧版还开着的时候，NSIS 卸不掉旧文件，会弹「Failed to uninstall old application files…
// Please try running the installer again.: 2」。所以先把它关掉，等进程真的退干净再装。
function closeRunningApp() {
  if (appProcessCount() === 0) return true;
  sendPhase('正在关闭正在运行的旧版本…');
  spawnSync('taskkill.exe', ['/IM', 'WuyouBeike.exe', '/T', '/F'], { windowsHide: true });
  for (let i = 0; i < 40; i++) {
    if (appProcessCount() === 0) return true;
    sleepMs(250);
  }
  return appProcessCount() === 0;
}

// 静默安装：以管理员身份跑 NSIS 包。UAC 只弹一次，之后由我们自己的窗口显示进度。
function startInstall(dir) {
  const exe = payloadPath();
  if (!exe) return { ok: false, error: '安装载荷缺失（payload 目录里没有 Setup exe）' };

  if (!closeRunningApp()) {
    return { ok: false, error: '没能关闭正在运行的旧版本，请手动退出「无忧录课」后重试。' };
  }

  installing = true;
  const target = dir || DEFAULT_DIR;
  // -PassThru + exit $p.ExitCode：把 NSIS 的真实退出码带回来，否则 PowerShell 一律返回 0，
  // 失败也当成功，界面直接跳“完成”。
  const ps = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
    `$p = Start-Process -FilePath '${exe}' -ArgumentList '/S','/D=${target}' -Verb RunAs -Wait -PassThru; exit $p.ExitCode`,
  ];

  sendPhase('等待系统授权（UAC）…');
  installChild = spawn('powershell.exe', ps, { windowsHide: true });

  let finished = false;
  installChild.on('exit', (code) => {
    finished = true;
    installing = false;
    installChild = null;
    win && win.webContents.send('install-done', { ok: code === 0, code, dir: target });
  });

  // 进度：按目标目录已写入字节估算（NSIS 静默模式没有进度输出）
  const timer = setInterval(() => {
    if (!installing) { clearInterval(timer); return; }
    let bytes = 0;
    try {
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else { try { bytes += fs.statSync(p).size; } catch {} }
        }
      };
      if (fs.existsSync(target)) walk(target);
    } catch {}
    const ratio = Math.min(0.97, bytes / EXPECTED_BYTES);
    win && win.webContents.send('install-progress', { ratio, bytes, done: finished });
  }, 900);

  return { ok: true, dir: target };
}

