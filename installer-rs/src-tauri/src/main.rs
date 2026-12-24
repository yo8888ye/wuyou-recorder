// 无忧录课 · 原生安装器外壳（Rust + 系统 WebView2）
//
// 和 1.0.x 的 Electron 外壳做同一件事，但外壳本体不内置 Chromium：
// 窗口用系统的 WebView2 渲染同一份四页 HTML，业务只有「选目录 → 关旧进程 →
// 清 HKCU 卸载登记 → 静默跑载荷 → 报进度」，所以体积从 ~90MB 降到几 MB。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use serde_json::json;
use tauri::{Emitter, Manager};

use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const EXPECTED_BYTES: u64 = 560 * 1024 * 1024;

const SHELL_VERSION: &str = "1.0.28";
const INSTALLER_ENTRY_KEY: &str =
    "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\WuyouBeikeInstaller";

// ---------------------------------------------------------------------------
// Windows Job Object：外壳一旦退出（包括被强杀），整个 job 里的进程会被系统连带杀掉，
// 不会留下还在写盘的 setup.exe 和一堆 msedgewebview2。
// 不引 crate，直接声明三个 kernel32 函数，省依赖也避免 CI 拉包失败。
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 现场日志：安装到一半外壳会自己消失（真机 1.0.20 / 1.0.21 / 1.0.22 都是约 100~150 秒
// 后 exit=0，窗口先没、进程跟着没），事件日志里什么都没有。所以这里把关键节点写进
// %TEMP%\wuyou-inst-shell.log，出事之后能直接看出到底是关窗、退出事件还是进程被外部干掉。
// ---------------------------------------------------------------------------
static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

fn log_line(msg: &str) {
    let t = *START.get_or_init(std::time::Instant::now);
    let tmp = std::env::var("TEMP").unwrap_or_else(|_| "C:\\Windows\\Temp".to_string());
    let path = PathBuf::from(tmp).join("wuyou-inst-shell.log");
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path) {
        use std::io::Write;
        let _ = writeln!(f, "[{:7.2}s] {}", t.elapsed().as_secs_f64(), msg);
    }
}

const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(attrs: *mut core::ffi::c_void, name: *const u16) -> *mut core::ffi::c_void;
    fn SetInformationJobObject(job: *mut core::ffi::c_void, class: u32, info: *const core::ffi::c_void, len: u32) -> i32;
    fn AssignProcessToJobObject(job: *mut core::ffi::c_void, process: *mut core::ffi::c_void) -> i32;
}

/// 建一个「句柄一关就杀光组内进程」的 job；句柄一直挂在 Shared 上，进程死即关闭。
///
/// 实测（本机 Win11 + 1.0.15）：传 JobObjectBasicLimitInformation(2) + 64 字节结构会返回
/// ERROR_INVALID_PARAMETER(87)，传 ExtendedLimitInformation(9) 但长度 112 会返回
/// ERROR_BAD_LENGTH(24)，只有 cls=9 + cb=144 才成功；LimitFlags 在偏移 16。
/// 所以这里用一个 144 字节（18×u64，8 字节对齐）的零缓冲，只写 flags，别的字段全 0。
fn make_kill_on_close_job() -> Option<isize> {
    unsafe {
        let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
        if job.is_null() {
            return None;
        }
        let mut buf = [0u64; 18]; // 144 bytes
        *(buf.as_mut_ptr() as *mut u32).add(4) = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let _ = SetInformationJobObject(
            job,
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            buf.as_ptr() as *const core::ffi::c_void,
            144,
        );
        Some(job as isize)
    }
}

fn join_job(job: isize, child: &Child) -> bool {
    unsafe { AssignProcessToJobObject(job as *mut core::ffi::c_void, child.as_raw_handle() as *mut core::ffi::c_void) != 0 }
}

// 载荷在编译期就嵌进 exe（CI 会先把 3.5.x 的 setup 放到 ../payload/setup.exe）。
// 这样分发出去只有一个文件，用户不会看到 resources/payload 这层目录。
static PAYLOAD: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../payload/setup.exe"));
const PAYLOAD_VERSION: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../payload/VERSION"));

struct Shared {
    child: Mutex<Option<Child>>,
    installing: AtomicBool,
    /// Job Object 句柄（isize）。外壳进程退出时句柄自动关闭 → 组内进程全被杀。
    job: Mutex<Option<isize>>,
    /// 本次用过的载荷临时文件（装完/取消/失败时删掉）。
    payload_path: Mutex<Option<PathBuf>>,
    /// 覆盖安装时被整体挪开的旧目录（装成功后后台删掉，失败则挪回去）。
    staged_old: Mutex<Option<PathBuf>>,
}

fn sys_dir() -> PathBuf {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
    Path::new(&root).join("System32")
}

fn powershell() -> PathBuf {
    sys_dir().join("WindowsPowerShell").join("v1.0").join("powershell.exe")
}

fn run_quiet(exe: PathBuf, args: &[&str]) -> Option<std::process::Output> {
    let mut c = Command::new(exe);
    c.args(args);
    c.creation_flags(CREATE_NO_WINDOW);
    c.output().ok()
}

fn ps_run(script: &str) -> Option<std::process::Output> {
    run_quiet(powershell(), &["-NoProfile", "-NonInteractive", "-Command", script])
}

fn app_process_count() -> usize {
    match run_quiet(sys_dir().join("tasklist.exe"), &["/FI", "IMAGENAME eq WuyouBeike.exe", "/NH"]) {
        Some(o) => String::from_utf8_lossy(&o.stdout)
            .lines()
            .filter(|l| l.to_lowercase().contains("wuyoubeike.exe"))
            .count(),
        None => {
            // PATH 被裁剪时 tasklist 解析不到，退回 PowerShell。
            let n = ps_run("(Get-Process WuyouBeike -ErrorAction SilentlyContinue | Measure-Object).Count")
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default();
            n.parse::<usize>().unwrap_or(0)
        }
    }
}

/// 旧客户端还开着的时候，NSIS 在 `/S` 下会一直等它退出（表现就是界面停在 0%）。
fn close_running_app() -> bool {
    if app_process_count() == 0 {
        return true;
    }
    let _ = run_quiet(sys_dir().join("taskkill.exe"), &["/IM", "WuyouBeike.exe", "/T", "/F"]);
    if app_process_count() > 0 {
        let _ = ps_run("Get-Process WuyouBeike -ErrorAction SilentlyContinue | Stop-Process -Force");
    }
    for _ in 0..40 {
        if app_process_count() == 0 {
            return true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    app_process_count() == 0
}

/// per-user 安装模式下 NSIS 只认 HKCU；清掉旧登记，安装就不去跑旧卸载器（那个在装了
/// 安全软件的机器上会返回 2，一个文件都删不掉）。
fn clear_hkcu_uninstall() {
    let _ = ps_run(
        "$r='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; \
         Get-ChildItem $r -ErrorAction SilentlyContinue | ForEach-Object { \
           if ((Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).UninstallString -like '*WuyouBeike*') { \
             Remove-Item $_.PSPath -Recurse -Force -ErrorAction SilentlyContinue } }",
    );
}

fn default_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| "C:\\Users\\Public".to_string());
    PathBuf::from(base).join("Programs").join("WuyouBeike").join("Recorder")
}

/// 载荷落地路径：**固定**放在 `%LOCALAPPDATA%\Programs\WuyouBeike\Installer\` 下。
///
/// 真机（2026-12-24 08:52）抓到的真凶：360 安全卫士「文件防护」弹窗拦截
/// 「有程序试图修改关键程序 DLL 文件」，风险程序就是我们的载荷、目标是 Recorder 安装目录。
/// 拦截期间载荷进程活着但一个字节都不写（CPU 空转），弹窗倒计时走完就判「阻止」，安装永远停在原地
/// —— 1.0.20 之后所有「装到 95% 就消失 / 第三步卡死」都是它干的。
/// 360 的放行是**按文件路径**记的，所以载荷路径必须稳定：用户第一次点「允许本次操作 / 不再提醒」
/// 之后，以后每次安装都不会再弹（改成每次随机的临时文件名，等于每次都重新弹一遍，越改越糟）。
/// 同时它放在 Installer 目录、不在 Recorder 安装目录里，覆盖安装「挪走旧目录」时不会被搬走。
fn payload_tmp() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("C:\\Users\\Public"));
    let dir = base.join("Programs").join("WuyouBeike").join("Installer");
    let _ = fs::create_dir_all(&dir);
    dir.join("wuyou-installer-payload.exe")
}

/// 启动时顺手把上一次留下的安装载荷清掉（安装器被杀掉时来不及删）。
fn sweep_old_payloads() {
    let tmp = std::env::var("TEMP").unwrap_or_else(|_| "C:\\Windows\\Temp".to_string());
    if let Ok(rd) = fs::read_dir(&tmp) {
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_lowercase();
            let is_payload = (name.starts_with("wuyou-setup-") || name.starts_with("wuyou-rs-payload-"))
                && name.ends_with(".exe");
            if is_payload {
                let _ = fs::remove_file(&p);
            }
        }
    }
}

/// 目录总字节（不看 mtime）。覆盖安装时用它算「这次到底写进去多少」。
fn dir_total(root: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        let entries = match fs::read_dir(&d) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for e in entries.flatten() {
            let p = e.path();
            match e.file_type() {
                Ok(t) if t.is_dir() => stack.push(p),
                Ok(t) if t.is_file() => {
                    if let Ok(md) = e.metadata() {
                        total += md.len();
                    }
                }
                _ => {}
            }
        }
    }
    total
}

fn dir_count(root: &Path) -> usize {
    let mut n = 0usize;
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        if let Ok(entries) = fs::read_dir(&d) {
            for e in entries.flatten() {
                match e.file_type() {
                    Ok(t) if t.is_dir() => stack.push(e.path()),
                    Ok(t) if t.is_file() => n += 1,
                    _ => {}
                }
            }
        }
    }
    n
}

/// 判断「装完了」。载荷被安全软件拦掉时会**提前返回 exit=0**（写了一半就退出，
/// 真机实测：147 文件 / 326.7MB 也算成功），所以 exit code 不能信，必须核对落地结果。
fn looks_complete(root: &Path) -> bool {
    let files = dir_count(root);
    let bytes = dir_total(root);
    log_line(&format!("verify install files={files} bytes={bytes}"));
    files >= 150 && bytes >= 540 * 1024 * 1024
}

fn dir_bytes(root: &Path, since: SystemTime) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        let entries = match fs::read_dir(&d) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for e in entries.flatten() {
            let p = e.path();
            match e.file_type() {
                Ok(t) if t.is_dir() => stack.push(p),
                Ok(t) if t.is_file() => {
                    if let Ok(md) = e.metadata() {
                        if md.modified().map(|m| m >= since).unwrap_or(false) {
                            total += md.len();
                        }
                    }
                }
                _ => {}
            }
        }
    }
    total
}


// ---------------------------------------------------------------------------
// 残留检测：旧版 3.5.28 装在 Program Files（per-machine），以及上一代安装器留下的
// Public 桌面 / ProgramData 开始菜单快捷方式。删这两类都要管理员，所以只做检测，
// 第 4 页给一个「清理旧版本（需管理员一次）」按钮，用户点了才提权。
// ---------------------------------------------------------------------------
fn program_files_dir() -> PathBuf {
    let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".to_string());
    PathBuf::from(pf).join("WuyouBeike").join("Recorder")
}

fn public_shortcuts() -> Vec<PathBuf> {
    let public = std::env::var("PUBLIC").unwrap_or_else(|_| "C:\\Users\\Public".to_string());
    let pd = std::env::var("ProgramData").unwrap_or_else(|_| "C:\\ProgramData".to_string());
    vec![
        PathBuf::from(public).join("Desktop").join("无忧录课.lnk"),
        PathBuf::from(pd).join("Microsoft").join("Windows").join("Start Menu").join("Programs").join("无忧录课.lnk"),
    ]
}

fn stale_state() -> serde_json::Value {
    let pm = program_files_dir();
    let pm_dir = pm.exists();
    let pm_exe = pm.join("WuyouBeike.exe").exists();
    let public_lnk = public_shortcuts().iter().filter(|p| p.exists()).count();
    json!({
        "pmDir": pm_dir,
        "pmExe": pm_exe,
        "pmPath": pm.to_string_lossy(),
        "publicLnk": public_lnk,
        "any": pm_dir || public_lnk > 0,
    })
}

fn ps1_path(name: &str) -> PathBuf {
    let tmp = std::env::var("TEMP").unwrap_or_else(|_| "C:\\Windows\\Temp".to_string());
    PathBuf::from(tmp).join(name)
}

/// 写一个 UTF-8(BOM) 的 ps1 —— 中文路径在 PS 里必须有 BOM 才不会乱码。
fn write_ps1(path: &Path, body: &str) -> std::io::Result<()> {
    let mut bytes = vec![0xEFu8, 0xBB, 0xBF];
    bytes.extend_from_slice(body.as_bytes());
    fs::write(path, bytes)
}

/// 提权清理旧 per-machine 安装 + 公共快捷方式。
/// 这里只「弹一次 UAC」，由用户自己点「是」；不做任何静默提权尝试。
#[tauri::command]
fn clean_old() -> serde_json::Value {
    let pm = program_files_dir();
    let lnks = public_shortcuts();
    let mut body = String::from("$ErrorActionPreference='SilentlyContinue'\r\n");
    body.push_str(&format!("$d='{}'\r\n", pm.to_string_lossy()));
    body.push_str("if(Test-Path $d){Remove-Item $d -Recurse -Force}\r\n");
    for l in &lnks {
        body.push_str(&format!("Remove-Item '{}' -Force\r\n", l.to_string_lossy()));
    }
    // 只清「装在 Program Files 里」的那条卸载登记，别动当前用户目录里的新版本
    body.push_str(
        "foreach($r in @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall')){\r\n\
         \x20 Get-ChildItem $r | ForEach-Object { $p=Get-ItemProperty $_.PSPath; \
         if($p.DisplayName -like '*无忧*' -and $p.UninstallString -notlike '*AppData\\Local\\Programs\\WuyouBeike*'){ Remove-Item $_.PSPath -Recurse -Force } } }\r\n",
    );
    // WuyouBeike 目录下只该有 Recorder（录课本体）和 Installer（外壳副本）。
    // 之前 1.0.18 把 /currentuser 塞进 /D 后面，装出过一个 "Recorder currentuser" 的野目录，
    // 这里顺手清掉。
    body.push_str(
        "$wb=Join-Path $env:LOCALAPPDATA 'Programs\\WuyouBeike'\r\n\
         if(Test-Path $wb){ Get-ChildItem $wb -Directory | Where-Object { $_.Name -notmatch '^(Recorder|Installer)$' } | ForEach-Object { Remove-Item $_.FullName -Recurse -Force } }\r\n",
    );
    body.push_str("Remove-Item 'HKLM:\\SOFTWARE\\com.wuyou.beike.recorder' -Recurse -Force\r\n");
    body.push_str("Remove-Item 'HKCU:\\SOFTWARE\\com.wuyou.beike.recorder' -Recurse -Force\r\n");

    let script = ps1_path("wuyou-clean-old.ps1");
    if write_ps1(&script, &body).is_err() {
        return json!({"ok": false, "error": "无法写出清理脚本", "stale": stale_state()});
    }
    let ps = powershell();
    let cmd = format!(
        "Start-Process -FilePath '{}' -Verb RunAs -Wait -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','{}')",
        ps.to_string_lossy(),
        script.to_string_lossy()
    );
    let out = ps_run(&cmd);
    let ok = out.is_some();
    let st = stale_state();
    let gone = !st["any"].as_bool().unwrap_or(true);
    json!({
        "ok": gone,
        "error": if gone { "" } else { "清理没有完成（可能取消了 UAC 授权，或者文件仍被占用）。可以再点一次。" },
        "stale": st,
        "note": if ok { "" } else { "清理进程没有正常返回" },
    })
}

#[tauri::command]
fn get_stale() -> serde_json::Value {
    stale_state()
}

// ---------------------------------------------------------------------------
// 安装器自己也要有条卸载登记，否则「应用列表」里一直挂着老的 1.0.11。
// 做法：把外壳自身复制到 %LOCALAPPDATA%\Programs\WuyouBeike\Installer\，
// 卸载命令指到那份副本 + --uninstall-self，运行时自删登记和目录。
// ---------------------------------------------------------------------------
fn same_file(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

fn installer_copy_path() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| "C:\\Users\\Public".to_string());
    PathBuf::from(base).join("Programs").join("WuyouBeike").join("Installer").join("WuyouInstaller.exe")
}

fn clear_stale_installer_entries() {
    let filter = format!(
        "foreach($r in @('HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall')){{ \
           Get-ChildItem $r -ErrorAction SilentlyContinue | ForEach-Object {{ \
             $p=Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue; \
             if($p.DisplayName -like '*无忧*安装器*' -and $p.DisplayVersion -ne '{0}'){{ \
               Remove-Item $_.PSPath -Recurse -Force -ErrorAction SilentlyContinue }} }} }}",
        SHELL_VERSION
    );
    let _ = ps_run(&filter);
}

fn sync_installer_entry() {
    clear_stale_installer_entries();
    let dst = installer_copy_path();
    if let Ok(cur) = std::env::current_exe() {
        // 别用「比大小」判断要不要覆盖：外壳两次发版的 exe 大小常常一模一样（1.0.18/1.0.19
        // 都是 172,184,064 字节），旧逻辑会跳过复制，结果应用列表里登记的是 1.0.19、
        // Installer 目录里躺的还是 1.0.18。只有「自己就在这个位置上」时才不复制。
        if !same_file(&cur, &dst) {
            if let Some(parent) = dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::copy(&cur, &dst);
        }
    }
    let exe = if dst.exists() { dst } else { std::env::current_exe().unwrap_or(dst) };
    let reg = sys_dir().join("reg.exe");
    let key = format!("HKCU\\{}", INSTALLER_ENTRY_KEY);
    let uninstall = format!("\"{}\" --uninstall-self", exe.to_string_lossy());
    let icon = format!("{},0", exe.to_string_lossy());
    let vals = [
        ("DisplayName", "无忧录课 安装器"),
        ("DisplayVersion", SHELL_VERSION),
        ("Publisher", "无忧备课通"),
        ("DisplayIcon", icon.as_str()),
        ("UninstallString", uninstall.as_str()),
        ("NoModify", "1"),
        ("NoRepair", "1"),
    ];
    for (k, v) in vals {
        let _ = run_quiet(
            reg.clone(),
            &["add", key.as_str(), "/v", k, "/t", "REG_SZ", "/d", v, "/f"],
        );
    }
}

fn self_uninstall() {
    let reg = sys_dir().join("reg.exe");
    let key = format!("HKCU\\{}", INSTALLER_ENTRY_KEY);
    let _ = run_quiet(reg, &["delete", key.as_str(), "/f"]);
    if let Ok(cur) = std::env::current_exe() {
        if let Some(dir) = cur.parent() {
            let dir_s = dir.to_string_lossy().to_string();
            let script = format!("ping -n 4 127.0.0.1 >nul & rd /s /q \"{}\"", dir_s);
            let mut c = Command::new("cmd");
            // 等本进程退出后再删目录，否则文件被占用删不掉
            c.args(["/c", script.as_str()]);
            c.creation_flags(CREATE_NO_WINDOW);
            let _ = c.spawn();
        }
    }
}

#[tauri::command]
fn bootstrap() -> serde_json::Value {
    json!({
        "dir": default_dir().to_string_lossy(),
        "version": PAYLOAD_VERSION.trim(),
        "payloadMb": PAYLOAD.len() as u64 / (1024 * 1024),
        "payload": payload_tmp().to_string_lossy(),
        "dev": false,
        "shell": SHELL_VERSION,
        "stale": stale_state(),
    })
}

#[tauri::command]
fn pick_dir() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("选择安装位置")
        .set_directory(default_dir())
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string())
}

/// 把内嵌载荷写到临时文件并拉起它。失败返回错误文案。
fn spawn_payload(shared: &Arc<Shared>, target: &str, no_console: bool, use_job: bool) -> Result<PathBuf, String> {
    let tmp = payload_tmp();
    fs::write(&tmp, PAYLOAD).map_err(|e| format!("无法写出安装载荷：{e}"))?;
    let mut cmd = Command::new(&tmp);
    cmd.arg("/S").arg("/currentuser").arg(format!("/D={target}"));
    if no_console {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let job = if use_job { make_kill_on_close_job() } else { None };
    if let Some(j) = job {
        *shared.job.lock().unwrap() = Some(j);
    }
    let child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            return Err(format!("安装程序没能启动：{e}"));
        }
    };
    if let Some(j) = *shared.job.lock().unwrap() {
        let ok = join_job(j, &child);
        log_line(&format!("join_job ok={ok}"));
    }
    log_line(&format!("payload spawned pid={} path={}", child.id(), tmp.to_string_lossy()));
    *shared.child.lock().unwrap() = Some(child);
    *shared.payload_path.lock().unwrap() = Some(tmp.clone());
    Ok(tmp)
}

fn drop_payload_file(shared: &Arc<Shared>) {
    if let Some(p) = shared.payload_path.lock().unwrap().take() {
        let _ = fs::remove_file(p);
    }
}

#[tauri::command]
fn start_install(app: tauri::AppHandle, state: tauri::State<'_, Arc<Shared>>, dir: Option<String>) -> serde_json::Value {
    let target = match dir {
        Some(d) if !d.trim().is_empty() => d,
        _ => default_dir().to_string_lossy().to_string(),
    };
    if !close_running_app() {
        return json!({"ok": false, "error": "没能关闭正在运行的旧版本，请手动退出「无忧录课」后重试。"});
    }

    let shared = state.inner().clone();
    shared.installing.store(true, Ordering::SeqCst);
    log_line(&format!("start_install target={target}"));
    clear_hkcu_uninstall();

    // 覆盖安装的坑（真机 2026-12-24 实测）：目标目录里已有旧版本文件时，NSIS 静默安装会
    // 卡在「删除/覆盖旧文件」阶段空转，150 秒都写不进一个字节（同样的载荷装进空目录只要 20 秒）。
    // 所以先把旧目录整体改名挪开，装进干净目录；装成功再后台删掉旧目录，装失败就把它挪回来，
    // 用户不会落到「半新半旧」的坏安装里。
    if let Ok(md) = fs::metadata(&target) {
        if md.is_dir() {
            let nanos = SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let old_dir = PathBuf::from(format!("{target}.old-{nanos:x}"));
            match fs::rename(&target, &old_dir) {
                Ok(_) => {
                    log_line(&format!("staged old dir away -> {}", old_dir.to_string_lossy()));
                    *shared.staged_old.lock().unwrap() = Some(old_dir);
                }
                Err(e) => log_line(&format!("stage old dir failed: {e}")),
            }
        }
    }

    let _ = app.emit("install-phase", json!({"text": "正在写入程序文件…"}));

    // 调试开关（默认都开，即正常行为）：WRS_JOB=0 不建 Job，WRS_NOCONSOLE=0 不用 CREATE_NO_WINDOW
    let no_console = std::env::var("WRS_NOCONSOLE").map(|v| v.trim() != "0").unwrap_or(true);
    let use_job = std::env::var("WRS_JOB").map(|v| v.trim() != "0").unwrap_or(true);
    log_line(&format!("spawn flags noconsole={no_console} job={use_job}"));

    if let Err(e) = spawn_payload(&shared, &target, no_console, use_job) {
        shared.installing.store(false, Ordering::SeqCst);
        return json!({"ok": false, "error": e});
    }

    // 进度线程：NSIS 静默模式没有进度输出，只能盯着目标目录的字节总量变化。
    let app2 = app.clone();
    let sh2 = shared.clone();
    let target2 = target.clone();
    std::thread::spawn(move || {
        let t0 = SystemTime::now();
        let base = dir_total(Path::new(&target2));
        let fresh_install = base < 100 * 1024 * 1024;
        log_line(&format!("progress thread base={base} fresh={fresh_install}"));
        let mut stall_hinted = false;
        // 卡死重试：载荷被安全软件「挂住」时进程还在、字节数一动不动。
        // 记录总量最后一次变化的时间，35 秒没有任何变化就换一个新的临时路径重拉一次。
        let mut last_total = base;
        let mut last_change = std::time::Instant::now();
        let mut retried = false;
        loop {
            std::thread::sleep(Duration::from_millis(900));
            if !sh2.installing.load(Ordering::SeqCst) {
                return;
            }
            let total_now = dir_total(Path::new(&target2));
            if total_now != last_total {
                last_total = total_now;
                last_change = std::time::Instant::now();
            }
            // 注意：载荷里的文件带着压缩包内的原始 mtime，按「修改时间晚于开始时间」统计恒为 0
            // （1.0.27 之前进度条一直卡 0% 就是这个原因），所以干净安装直接用目录总字节数。
            let bytes = if fresh_install { total_now } else { total_now.saturating_sub(base.min(total_now)) };
            let elapsed = t0.elapsed().unwrap_or_default();
            let ratio = if fresh_install {
                (bytes as f64 / EXPECTED_BYTES as f64).min(0.97)
            } else {
                (elapsed.as_secs_f64() / 60.0 * 0.95).min(0.95)
            };
            let _ = app2.emit("install-progress", json!({"ratio": ratio, "bytes": bytes, "done": false}));

            let mut slot = sh2.child.lock().unwrap();
            if let Some(child) = slot.as_mut() {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        let code = status.code().unwrap_or(-1);
                        log_line(&format!("payload exited code={code} wrote={bytes}"));
                        *slot = None;
                        sh2.installing.store(false, Ordering::SeqCst);
                        drop_payload_file(&sh2);
                        let complete = code == 0 && looks_complete(Path::new(&target2));
                        if complete {
                            sync_installer_entry();
                            // 装成功了，后台把挪走的旧目录删掉（560MB，别拖住 UI）。
                            if let Some(old_dir) = sh2.staged_old.lock().unwrap().take() {
                                std::thread::spawn(move || {
                                    let _ = fs::remove_dir_all(&old_dir);
                                });
                            }
                        }
                        if !complete {
                            if let Some(old_dir) = sh2.staged_old.lock().unwrap().take() {
                            // 装失败：把半成品清掉，旧版本挪回去，保证还能用。
                            let _ = fs::remove_dir_all(&target2);
                            let _ = fs::rename(&old_dir, &target2);
                            log_line("install failed, restored old dir");
                        }
                        let err = if !complete {
                            Some("安装没有写完：安全软件（360 文件防护 / 电脑管家）拦截了写入。安装包已经回滚，你原来的版本还能正常用。请在弹出的拦截框里点「允许本次操作」并勾上「不再提醒」，再点「重新安装」。")
                        } else { None };
                        let _ = app2.emit("install-done", json!({"ok": complete, "code": code, "dir": target2, "error": err}));
                        return;
                    }
                    Ok(None) => {}
                    Err(_) => {}
                }
            }
            drop(slot);

            // 不再自动换路径重试（换文件名只会让 360 再弹一次拦截框），这里只做提示
            if false && !retried && last_change.elapsed() > Duration::from_secs(35) && sh2.installing.load(Ordering::SeqCst) {
                retried = true;
                log_line("payload stalled 35s without any write, respawn with fresh temp path");
                if let Some(child) = sh2.child.lock().unwrap().as_mut() {
                    let _ = child.kill();
                }
                *sh2.child.lock().unwrap() = None;
                drop_payload_file(&sh2);
                let _ = app2.emit("install-phase", json!({"text": "安装程序被拦住了，换个临时位置重试…"}));
                match spawn_payload(&sh2, &target2, no_console, use_job) {
                    Ok(_) => {
                        last_change = std::time::Instant::now();
                        last_total = dir_total(Path::new(&target2));
                    }
                    Err(e) => {
                        sh2.installing.store(false, Ordering::SeqCst);
                        let _ = app2.emit("install-done", json!({"ok": false, "code": -3, "dir": target2, "error": e}));
                        return;
                    }
                }
                continue;
            }

            if bytes == 0 && elapsed > Duration::from_secs(150) {
                if let Some(child) = sh2.child.lock().unwrap().as_mut() {
                    let _ = child.kill();
                }
                *sh2.child.lock().unwrap() = None;
                sh2.installing.store(false, Ordering::SeqCst);
                drop_payload_file(&sh2);
                if let Some(old_dir) = sh2.staged_old.lock().unwrap().take() {
                    let _ = fs::remove_dir_all(&target2);
                    let _ = fs::rename(&old_dir, &target2);
                    log_line("timeout, restored old dir");
                }
                let _ = app2.emit(
                    "install-done",
                    json!({"ok": false, "code": -2, "dir": target2,
                           "error": "安装程序一直没有写入文件，已被安全软件拦住或旧版本没退干净。安装包已回滚，原来的版本还能用；请在拦截框里点「允许本次操作」后重试。"}),
                );
                return;
            }
            if !stall_hinted && last_change.elapsed() > Duration::from_secs(12) {
                stall_hinted = true;
                log_line("no write for 12s, hint user about security prompt");
                let _ = app2.emit(
                    "install-phase",
                    json!({"text": "如果 360 安全卫士/电脑管家弹出了拦截提示：请点「允许本次操作」，勾上「不再提醒」以后就不会再问了，安装会自动继续。"}),
                );
            }
        }
    });

    json!({"ok": true, "dir": target})
}

#[tauri::command]
fn cancel_install(state: tauri::State<'_, Arc<Shared>>) -> bool {
    if let Some(child) = state.child.lock().unwrap().as_mut() {
        let _ = child.kill();
    }
    *state.child.lock().unwrap() = None;
    state.installing.store(false, Ordering::SeqCst);
    if let Some(p) = state.payload_path.lock().unwrap().take() {
        let _ = fs::remove_file(p);
    }
    true
}

#[tauri::command]
fn open_target(path: String) {
    let mut c = Command::new("cmd");
    c.args(["/c", "start", "", path.as_str()]);
    c.creation_flags(CREATE_NO_WINDOW);
    let _ = c.spawn();
}

#[tauri::command]
fn open_app(path: String) {
    let exe = Path::new(&path).join("WuyouBeike.exe").to_string_lossy().to_string();
    let mut c = Command::new("cmd");
    c.args(["/c", "start", "", exe.as_str()]);
    c.creation_flags(CREATE_NO_WINDOW);
    let _ = c.spawn();
}

#[tauri::command]
fn win_action(window: tauri::WebviewWindow, action: String) {
    match action.as_str() {
        "min" => {
            let _ = window.minimize();
        }
        "close" => {
            let _ = window.close();
        }
        _ => {}
    }
}

#[tauri::command]
fn start_drag(window: tauri::WebviewWindow) {
    let _ = window.start_dragging();
}

fn main() {
    log_line(&format!("boot {SHELL_VERSION} pid={}", std::process::id()));
    // 被「应用列表 → 卸载」调用时只做自清理，不开窗口
    if std::env::args().any(|a| a == "--uninstall-self") {
        self_uninstall();
        return;
    }
    let app = tauri::Builder::default()
        .setup(|app| {
            app.manage(Arc::new(Shared {
                child: Mutex::new(None),
                installing: AtomicBool::new(false),
                job: Mutex::new(None),
                payload_path: Mutex::new(None),
                staged_old: Mutex::new(None),
            }));
            sweep_old_payloads();
            // 启动时把老的 1.0.x 安装器登记摘掉，避免应用列表里出现两条
            clear_stale_installer_entries();
            // 安装进行中点右上角的 ×（或 Alt+F4）时只阻止关窗，不关进程：
            // 窗口一关用户就看不到进度了，还容易以为装坏了。
            if let Some(w) = app.get_webview_window("main") {
                let shared = app.state::<Arc<Shared>>().inner().clone();
                w.on_window_event(move |e| {
                    match e {
                        tauri::WindowEvent::CloseRequested { api, .. } => {
                            log_line(&format!("WindowEvent::CloseRequested installing={}", shared.installing.load(Ordering::SeqCst)));
                            if shared.installing.load(Ordering::SeqCst) {
                                api.prevent_close();
                            }
                        }
                        tauri::WindowEvent::Destroyed => log_line("WindowEvent::Destroyed"),
                        _ => {}
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            pick_dir,
            start_install,
            cancel_install,
            open_target,
            open_app,
            win_action,
            start_drag,
            clean_old,
            get_stale
        ])
        .build(tauri::generate_context!())
        .expect("安装器启动失败");

    // 安装进行中，窗口被关掉也不能退出：否则 Job Object 会连带杀掉正在写盘的载荷，
    // 盘上留下半个安装（真机 1.0.20 实测：装到 95% 把窗口一关，安装器 exit=0 退出、
    // 载荷被杀，Recorder 目录从 555MB 掉回 540MB）。
    std::panic::set_hook(Box::new(|info| {
        log_line(&format!("PANIC {info}"));
    }));
    app.run(|handle, event| match event {
        tauri::RunEvent::ExitRequested { code, api, .. } => {
            let shared = handle.state::<Arc<Shared>>();
            let inst = shared.installing.load(Ordering::SeqCst);
            log_line(&format!("RunEvent::ExitRequested code={code:?} installing={inst}"));
            if inst {
                api.prevent_exit();
            }
        }
        tauri::RunEvent::Exit => log_line("RunEvent::Exit"),
        tauri::RunEvent::WindowEvent { ref label, ref event, .. } => {
            let name = match event {
                tauri::WindowEvent::CloseRequested { .. } => "CloseRequested",
                tauri::WindowEvent::Destroyed => "Destroyed",
                tauri::WindowEvent::Focused(_) => "Focused",
                tauri::WindowEvent::Resized(_) => "Resized",
                tauri::WindowEvent::Moved(_) => "Moved",
                tauri::WindowEvent::ScaleFactorChanged { .. } => "ScaleFactorChanged",
                tauri::WindowEvent::DragDrop(_) => "DragDrop",
                _ => "other",
            };
            log_line(&format!("RunEvent::WindowEvent {label} {name}"));
        }
        _ => {}
    });
}
