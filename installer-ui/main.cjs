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
// 3.5.30：改成本用户目录，安装全程不需要管理员权限（Program Files 那条路在装了 360 的机器上
// 会被安全软件/UAC 卡在「0 · 正在准备」，实测根本装不进去）。
const DEFAULT_DIR = path.join(process.env.LOCALAPPDATA || 'C:\\Users\\Public', 'Programs', 'WuyouBeike', 'Recorder');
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
    let files = [];
    try {
      files = fs.readdirSync(d).filter((n) => /^WuyouBeike\.Setup\..*x64\.exe$/i.test(n));
    } catch {}
    if (!files.length) continue;
    // 覆盖安装不会去跑旧版卸载器（见 build/nsis-hooks.nsh 的说明），所以旧载荷会留在
    // 目录里。这里按版本号取最新的那个，顺手把更旧的删掉，否则界面会一直报旧版本、
    // 装出来的也是旧版本。
    const rank = (n) => (n.match(/Setup\.([\d.]+)-/) || [, ''])[1].split('.').map(Number);
    files.sort((a, b) => {
      const va = rank(a);
      const vb = rank(b);
      for (let i = 0; i < Math.max(va.length, vb.length); i++) {
        const diff = (vb[i] || 0) - (va[i] || 0);
        if (diff) return diff;
      }
      return 0;
    });
    for (const n of files.slice(1)) {
      try {
        fs.unlinkSync(path.join(d, n));
      } catch {}
    }
    return path.join(d, files[0]);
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

// 注意：不能只写 tasklist.exe / taskkill.exe。实测有机器（PATH 缺 System32，
// 或父进程环境被裁剪）解析不到这两个命令，spawnSync 直接 error，于是「没检测到
// 旧版本在跑」→ 不杀 → 载荷的 NSIS 在静默模式下卡在等待旧进程退出，界面就永远
// 停在第 3 步 0%，看起来跟「装不了」一模一样。这里一律用绝对路径，并留 PowerShell 兜底。
const SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows';
const SYS32 = path.join(SYSTEM_ROOT, 'System32');
const TASKLIST = path.join(SYS32, 'tasklist.exe');
const TASKKILL = path.join(SYS32, 'taskkill.exe');
const PWSH = path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function psCount(psExpr) {
  try {
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', psExpr], { windowsHide: true, encoding: 'utf8' });
    const n = parseInt(((r && r.stdout) || '').trim(), 10);
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

function appProcessCount() {
  try {
    const r = spawnSync(TASKLIST, ['/FI', 'IMAGENAME eq WuyouBeike.exe', '/NH'], {
      windowsHide: true,
      encoding: 'utf8',
    });
    if (!r || r.error || r.status !== 0) {
      return psCount('(Get-Process WuyouBeike -ErrorAction SilentlyContinue | Measure-Object).Count');
    }
    return (r.stdout || '').split('\n').filter((l) => /WuyouBeike\.exe/i.test(l)).length;
  } catch {
    return psCount('(Get-Process WuyouBeike -ErrorAction SilentlyContinue | Measure-Object).Count');
  }
}

// 旧版还开着的时候，NSIS 卸不掉旧文件，会弹「Failed to uninstall old application files…
// Please try running the installer again.: 2」。所以先把它关掉，等进程真的退干净再装。
function closeRunningApp() {
  if (appProcessCount() === 0) return true;
  sendPhase('正在关闭正在运行的旧版本…');
  try {
    spawnSync(TASKKILL, ['/IM', 'WuyouBeike.exe', '/T', '/F'], { windowsHide: true });
  } catch {}
  if (appProcessCount() > 0) {
    psCount('Get-Process WuyouBeike -ErrorAction SilentlyContinue | Stop-Process -Force; 0');
  }
  for (let i = 0; i < 40; i++) {
    if (appProcessCount() === 0) return true;
    sleepMs(250);
  }
  return appProcessCount() === 0;
}

// 静默安装：载荷按「当前用户」装进 %LOCALAPPDATA%，不碰管理员权限，进度由我们自己的窗口显示。
function startInstall(dir) {
  const exe = payloadPath();
  if (!exe) return { ok: false, error: '安装载荷缺失（payload 目录里没有 Setup exe）' };

  if (!closeRunningApp()) {
    return { ok: false, error: '没能关闭正在运行的旧版本，请手动退出「无忧录课」后重试。' };
  }

  installing = true;
  const target = dir || DEFAULT_DIR;
  sendPhase('正在写入程序文件…');

  // 3.5.30：不再请求管理员权限。载荷以「当前用户」方式安装进 %LOCALAPPDATA%，
  // 之前那条 RunAs + 清 HKLM 卸载登记的路径，在装了 360 的机器上会被
  // 主动防御/UAC 直接掐掉（表现就是停在第 3 步 0% 不动，或立刻报「安装没有完成」）。
  // 现在只清 HKCU 里属于旧版本的卸载登记（per-user 模式下 NSIS 只看 HKCU，
  // 旧卸载器返回 2 的问题也就不会出现），然后直接把载荷跑起来。
  const cleanupScript = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `Get-Process -Name WuyouBeike | Stop-Process -Force`,
    `foreach ($r in 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall') {`,
    `  Get-ChildItem -LiteralPath $r | ForEach-Object {`,
    `    $u = (Get-ItemProperty -LiteralPath $_.PSPath).UninstallString`,
    `    if ($u -like '*WuyouBeike*') { Remove-Item -LiteralPath $_.PSPath -Recurse -Force }`,
    `  }`,
    `}`,
  ].join('\n');
  try {
    spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(cleanupScript, 'utf16le').toString('base64')], { windowsHide: true });
  } catch {}

  const child = spawn(exe, ['/S', `/D=${target}`], { windowsHide: true });
  installChild = child;

  let finished = false;
  child.on('exit', (code) => {
    finished = true;
    installing = false;
    installChild = null;
    win && win.webContents.send('install-done', { ok: code === 0, code, dir: target });
  });
  child.on('error', (e) => {
    finished = true;
    installing = false;
    installChild = null;
    win && win.webContents.send('install-done', { ok: false, code: -1, error: String(e && e.message), dir: target });
  });

  // 进度：NSIS 静默模式没有进度输出，只能看目录。覆盖安装时旧文件本来就在，
  // 直接数总字节会一路 100%，所以只累计「这次开始之后被写过的文件」的字节。
  const t0 = Date.now() - 1000;
  let stallHinted = false;
  const timer = setInterval(() => {
    if (!installing) { clearInterval(timer); return; }
    let bytes = 0;
    try {
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else {
            try {
              const st = fs.statSync(p);
              if (st.mtimeMs >= t0) bytes += st.size;
            } catch {}
          }
        }
      };
      if (fs.existsSync(target)) walk(target);
    } catch {}
    const ratio = Math.min(0.97, bytes / EXPECTED_BYTES);
    const stalledFor = Date.now() - t0;
    if (!finished && bytes === 0 && stalledFor > 150000 && installChild) {
      // 载荷在静默模式下既没写文件也没退出，基本是旧进程没退干净或被安全软件拦住。
      // 不能让界面无限停在 0%，杀掉它并把真实原因交回去。
      try { installChild.kill(); } catch {}
      installing = false;
      installChild = null;
      clearInterval(timer);
      win && win.webContents.send('install-done', {
        ok: false,
        code: -2,
        dir: target,
        error: '安装程序启动后一直没有写入文件（可能旧版本没退干净，或被安全软件拦住）。',
      });
      return;
    }
    if (!finished && bytes === 0 && !stallHinted && stalledFor > 25000) {
      stallHinted = true;
      sendPhase('还停在 0？可能是安全软件拦住了写入。可以把本程序设为信任后点「重新安装」再试。');
    }
    win && win.webContents.send('install-progress', { ratio, bytes, done: finished });
  }, 900);

  return { ok: true, dir: target };
}

