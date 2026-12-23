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
  // 提权只弹一次，里面按顺序做三件事：
  // 1) 收掉还在跑的主程序（进程占着文件，卸载/覆盖都会失败）；
  // 2) 先摘掉旧版主程序留在系统里的「卸载登记」（UninstallString 指向 WuyouBeike 的那些）。
  //    原因：NSIS 包更新时会先去跑旧版卸载器，而这台机器上旧卸载器实际返回 2、
  //    什么都删不掉，于是弹出「Failed to uninstall old application files…: 2」直接中断。
  //    摘掉登记后安装包就跳过卸载器、直接覆盖写入，装完仍然是正常的一份程序。
  // 3) 跑载荷并把 NSIS 的真实退出码带回来（-PassThru + exit $p.ExitCode）。
  const q = (s) => s.replace(/'/g, "''");
  const psScript = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `Get-Process -Name WuyouBeike | Stop-Process -Force`,
    `Start-Sleep -Milliseconds 1500`,
    `foreach ($r in 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall') {`,
    `  Get-ChildItem -LiteralPath $r | ForEach-Object {`,
    `    $u = (Get-ItemProperty -LiteralPath $_.PSPath).UninstallString`,
    `    if ($u -like '*WuyouBeike*') { Remove-Item -LiteralPath $_.PSPath -Recurse -Force }`,
    `  }`,
    `}`,
    `$p = Start-Process -FilePath '${q(exe)}' -ArgumentList @('/S', '/D=${q(target)}') -Wait -PassThru`,
    `exit $p.ExitCode`,
  ].join('\n');
  const ps = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(psScript, 'utf16le').toString('base64')];
  // 上面这串要用管理员身份跑：Node 自己不能提权，所以外面再套一层（非提权）PowerShell 来 RunAs，
  // 并把内层的退出码透传回来。
  // 注意：用户在 UAC 上点「否」时 Start-Process 会抛错、$p 为空，原来那句「exit $p.ExitCode」
  // 会变成 exit 空值 → 退出码 0，界面就误报「装好了」。这里必须显式捕获，返回 1223（用户取消）。
  const outer = [
    `$ErrorActionPreference = 'Stop'`,
    `try {`,
    `  $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${ps[3]}') -Verb RunAs -Wait -PassThru`,
    `  if ($null -eq $p) { exit 1223 }`,
    `  exit $p.ExitCode`,
    `} catch { exit 1223 }`,
  ].join('\n');

  sendPhase('正在请求管理员权限 —— 请在屏幕弹出的系统窗口里点「是」');
  // 授权窗口在安全桌面上，可能被别的窗口挡住不回焦点，任务栏闪一下提示用户去看。
  try { win && win.flashFrame(true); } catch {}
  installChild = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(outer, 'utf16le').toString('base64')], {
    windowsHide: true,
  });

  let finished = false;
  installChild.on('exit', (code) => {
    finished = true;
    installing = false;
    installChild = null;
    try { win && win.flashFrame(false); } catch {}
    win && win.webContents.send('install-done', { ok: code === 0, code, dir: target });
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
    if (!finished && bytes === 0 && !stallHinted && Date.now() - t0 > 25000) {
      stallHinted = true;
      sendPhase('还停在 0？如果一直没看到系统授权窗口，点「重新安装」会再弹一次；也可以在 360 里把本程序设为信任。');
    }
    win && win.webContents.send('install-progress', { ratio, bytes, done: finished });
  }, 900);

  return { ok: true, dir: target };
}

