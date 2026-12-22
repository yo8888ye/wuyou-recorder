const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('inst', {
  bootstrap: () => ipcRenderer.invoke('bootstrap'),
  pickDir: () => ipcRenderer.invoke('pick-dir'),
  startInstall: (dir) => ipcRenderer.invoke('start-install', dir),
  cancelInstall: () => ipcRenderer.invoke('cancel-install'),
  openTarget: (p) => ipcRenderer.invoke('open-target', p),
  openApp: (p) => ipcRenderer.invoke('open-app', p),
  winAction: (a) => ipcRenderer.invoke('win-action', a),
  onProgress: (cb) => ipcRenderer.on('install-progress', (_e, d) => cb(d)),
  onPhase: (cb) => ipcRenderer.on('install-phase', (_e, d) => cb(d)),
  onDone: (cb) => ipcRenderer.on('install-done', (_e, d) => cb(d)),
});
