const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  if (typeof callback !== "function") throw new TypeError("Geri çağırım fonksiyon olmalı.");
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("pusulaOverlay", Object.freeze({
  onFocus: (callback) => subscribe("overlay:focus", callback),
  onCursor: (callback) => subscribe("overlay:cursor", callback),
  onAnnotations: (callback) => subscribe("overlay:annotations", callback),
  onConfig: (callback) => subscribe("overlay:config", callback),
  onActivity: (callback) => subscribe("overlay:activity", callback)
}));
