const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("mursidOverlay", Object.freeze({
  onFocus: (callback) => {
    if (typeof callback !== "function") throw new TypeError("Geri çağırım fonksiyon olmalı.");
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("overlay:focus", listener);
    return () => ipcRenderer.removeListener("overlay:focus", listener);
  }
}));
