// 把 Electron preload 暴露的 window.inst 接口，用 Tauri 的 invoke/event 重新实现一遍。
// 这样四页 HTML 一行都不用改（除了 <body> 后多引一个 <script>）。
(() => {
  const core = (window.__TAURI__ && window.__TAURI__.core) || null;
  const ev = (window.__TAURI__ && window.__TAURI__.event) || null;

  const subs = { progress: [], phase: [], done: [] };
  let readyResolve;
  const ready = new Promise((r) => { readyResolve = r; });

  const fire = (name, payload) => {
    (subs[name] || []).forEach((fn) => {
      try { fn(payload); } catch (e) { /* 单个回调出错不影响其它 */ }
    });
  };

  (async () => {
    try {
      if (ev) {
        await ev.listen('install-progress', (e) => fire('progress', e.payload));
        await ev.listen('install-phase', (e) => fire('phase', e.payload));
        await ev.listen('install-done', (e) => fire('done', e.payload));
      }
    } finally {
      readyResolve();
    }
  })();

  const invoke = (cmd, args) => ready.then(() => core.invoke(cmd, args || {}));

  window.inst = {
    bootstrap: () => invoke('bootstrap'),
    pickDir: () => invoke('pick_dir'),
    startInstall: (dir) => invoke('start_install', { dir: dir || null }),
    cancelInstall: () => invoke('cancel_install'),
    openTarget: (p) => invoke('open_target', { path: p }),
    openApp: (p) => invoke('open_app', { path: p }),
    winAction: (a) => invoke('win_action', { action: a }),
    cleanOld: () => invoke('clean_old'),
    getStale: () => invoke('get_stale'),
    onProgress: (cb) => subs.progress.push(cb),
    onPhase: (cb) => subs.phase.push(cb),
    onDone: (cb) => subs.done.push(cb),
  };

  // WebView2 不认 -webkit-app-region:drag，顶栏拖动只能自己转发给窗口。
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const t = e.target;
    if (!t || !t.closest) return;
    if (!t.closest('.tb')) return;
    if (t.closest('.wctl')) return;
    invoke('start_drag');
  });
})();
