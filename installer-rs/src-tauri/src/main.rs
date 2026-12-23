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

use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const EXPECTED_BYTES: u64 = 560 * 1024 * 1024;

// 载荷在编译期就嵌进 exe（CI 会先把 3.5.x 的 setup 放到 ../payload/setup.exe）。
// 这样分发出去只有一个文件，用户不会看到 resources/payload 这层目录。
static PAYLOAD: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../payload/setup.exe"));
const PAYLOAD_VERSION: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../payload/VERSION"));

struct Shared {
    child: Mutex<Option<Child>>,
    installing: AtomicBool,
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

fn payload_tmp() -> PathBuf {
    let tmp = std::env::var("TEMP").unwrap_or_else(|_| "C:\\Windows\\Temp".to_string());
    PathBuf::from(tmp).join(format!("wuyou-rs-payload-{}.exe", PAYLOAD_VERSION.trim()))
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

#[tauri::command]
fn bootstrap() -> serde_json::Value {
    json!({
        "dir": default_dir().to_string_lossy(),
        "version": PAYLOAD_VERSION.trim(),
        "payloadMb": PAYLOAD.len() as u64 / (1024 * 1024),
        "payload": payload_tmp().to_string_lossy(),
        "dev": false,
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
    clear_hkcu_uninstall();

    let _ = app.emit("install-phase", json!({"text": "正在写入程序文件…"}));

    let tmp = payload_tmp();
    if let Err(e) = fs::write(&tmp, PAYLOAD) {
        shared.installing.store(false, Ordering::SeqCst);
        return json!({"ok": false, "error": format!("无法写出安装载荷：{e}")});
    }

    let mut cmd = Command::new(&tmp);
    cmd.arg("/S").arg(format!("/D={target}"));
    cmd.creation_flags(CREATE_NO_WINDOW);
    let child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            shared.installing.store(false, Ordering::SeqCst);
            return json!({"ok": false, "error": format!("安装程序没能启动：{e}")});
        }
    };
    *shared.child.lock().unwrap() = Some(child);

    // 进度线程：NSIS 静默模式没有进度输出，只能盯着目标目录里「这次被写过的」文件。
    let app2 = app.clone();
    let sh2 = shared.clone();
    let target2 = target.clone();
    std::thread::spawn(move || {
        let t0 = SystemTime::now();
        let mut stall_hinted = false;
        loop {
            std::thread::sleep(Duration::from_millis(900));
            if !sh2.installing.load(Ordering::SeqCst) {
                return;
            }
            let bytes = dir_bytes(Path::new(&target2), t0);
            let ratio = (bytes as f64 / EXPECTED_BYTES as f64).min(0.97);
            let _ = app2.emit("install-progress", json!({"ratio": ratio, "bytes": bytes, "done": false}));

            let elapsed = t0.elapsed().unwrap_or_default();
            let mut slot = sh2.child.lock().unwrap();
            if let Some(child) = slot.as_mut() {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        let code = status.code().unwrap_or(-1);
                        *slot = None;
                        sh2.installing.store(false, Ordering::SeqCst);
                        let _ = app2.emit("install-done", json!({"ok": code == 0, "code": code, "dir": target2}));
                        return;
                    }
                    Ok(None) => {}
                    Err(_) => {}
                }
            }
            drop(slot);

            if bytes == 0 && elapsed > Duration::from_secs(150) {
                if let Some(child) = sh2.child.lock().unwrap().as_mut() {
                    let _ = child.kill();
                }
                *sh2.child.lock().unwrap() = None;
                sh2.installing.store(false, Ordering::SeqCst);
                let _ = app2.emit(
                    "install-done",
                    json!({"ok": false, "code": -2, "dir": target2,
                           "error": "安装程序启动后一直没有写入文件（可能旧版本没退干净，或被安全软件拦住）。"}),
                );
                return;
            }
            if bytes == 0 && !stall_hinted && elapsed > Duration::from_secs(25) {
                stall_hinted = true;
                let _ = app2.emit(
                    "install-phase",
                    json!({"text": "还停在 0？可能是安全软件拦住了写入。可以把本程序设为信任后点「重新安装」再试。"}),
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
    tauri::Builder::default()
        .setup(|app| {
            app.manage(Arc::new(Shared {
                child: Mutex::new(None),
                installing: AtomicBool::new(false),
            }));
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
            start_drag
        ])
        .run(tauri::generate_context!())
        .expect("安装器启动失败");
}
