const { contextBridge, ipcRenderer } = require("electron");

const api = Object.freeze({
  getStatus: () => ipcRenderer.invoke("app:status"),
  runNativeBench: () => ipcRenderer.invoke("native:bench"),
  discoverLocalLlms: () => ipcRenderer.invoke("llm:discover"),
  saveApiKey: (key) => ipcRenderer.invoke("settings:save-key", key),
  removeApiKey: () => ipcRenderer.invoke("settings:remove-key"),
  removePlannerKey: () => ipcRenderer.invoke("settings:remove-planner-key"),
  startSession: () => ipcRenderer.invoke("session:start"),
  stopSession: () => ipcRenderer.invoke("session:stop"),
  sendText: (text) => ipcRenderer.invoke("session:send-text", text),
  runLocalCommand: (text) => ipcRenderer.invoke("command:run-local", text),
  sendAudio: (bytes) => ipcRenderer.send("session:audio", bytes),
  listScreens: () => ipcRenderer.invoke("screen:list"),
  selectScreen: (sourceId) => ipcRenderer.invoke("screen:select", sourceId),
  lookAtScreen: (sourceId) => ipcRenderer.invoke("screen:look", sourceId),
  setComputerControl: (enabled) => ipcRenderer.invoke("computer:set-enabled", enabled),
  setExecutionMode: (mode) => ipcRenderer.invoke("execution:set-mode", mode),
  respondApproval: (requestId, approved) => ipcRenderer.invoke("approval:respond", requestId, approved),
  respondChoice: (requestId, index) => ipcRenderer.invoke("choice:respond", requestId, index),
  getPreferences: () => ipcRenderer.invoke("settings:get-preferences"),
  savePreferences: (patch) => ipcRenderer.invoke("settings:save-preferences", patch),
  clearMemory: () => ipcRenderer.invoke("memory:clear"),
  setWindowMode: (mode) => ipcRenderer.invoke("window:set-mode", mode),
  onState: (callback) => subscribe("session:state", callback),
  onUserTranscript: (callback) => subscribe("transcript:user", callback),
  onAssistantTranscript: (callback) => subscribe("transcript:assistant", callback),
  onTranscriptTurnComplete: (callback) => subscribe("transcript:turn-complete", callback),
  onStopRequested: (callback) => subscribe("session:stop-requested", callback),
  onAudio: (callback) => subscribe("audio:output", callback),
  onAudioInterrupt: (callback) => subscribe("audio:interrupt", callback),
  onNotice: (callback) => subscribe("app:notice", callback),
  onComputerControlState: (callback) => subscribe("computer:control-state", callback),
  onExecutionMode: (callback) => subscribe("execution:mode", callback),
  onApprovalRequest: (callback) => subscribe("approval:request", callback),
  onApprovalClear: (callback) => subscribe("approval:clear", callback),
  onChoiceRequest: (callback) => subscribe("choice:request", callback),
  onChoiceClear: (callback) => subscribe("choice:clear", callback),
  onActivityLog: (callback) => subscribe("activity:log", callback),
  onScreenFeedState: (callback) => subscribe("screen:feed-state", callback),
  onComputerActionResult: (callback) => subscribe("computer:action-result", callback),
  onWindowMode: (callback) => subscribe("window:mode", callback),
  onMetrics: (callback) => subscribe("metrics:update", callback),
  onToggleSession: (callback) => subscribe("session:toggle-requested", callback)
});

contextBridge.exposeInMainWorld("mursid", api);

function subscribe(channel, callback) {
  if (typeof callback !== "function") throw new TypeError("Geri çağırım fonksiyon olmalı.");
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}
