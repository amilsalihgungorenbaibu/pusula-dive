const tokenInput = document.getElementById("token");
const portInput = document.getElementById("port");
const statusBox = document.getElementById("status");
const saveButton = document.getElementById("save");

function refreshStatus() {
  chrome.runtime.sendMessage({ type: "pusula-status" }, (response) => {
    if (chrome.runtime.lastError || !response) {
      statusBox.textContent = "Durum alınamadı.";
      return;
    }
    if (!response.configured) {
      statusBox.textContent = "Jeton kaydedilmedi. Pusula Dive Ayarlar bölümünden jetonu kopyalayıp yapıştır.";
      return;
    }
    if (response.ok) {
      statusBox.textContent = `Bağlı · port ${response.status?.port || portInput.value}`;
    } else {
      statusBox.textContent = `Bağlanamadı: ${response.error || "Pusula Dive açık ve köprü çalışıyor olmalı."}`;
    }
  });
}

chrome.storage.local.get(["pusulaToken", "pusulaPort"]).then((stored) => {
  if (typeof stored.pusulaToken === "string") tokenInput.value = stored.pusulaToken;
  if (Number.isInteger(stored.pusulaPort)) portInput.value = String(stored.pusulaPort);
  refreshStatus();
});

saveButton.addEventListener("click", async () => {
  const token = tokenInput.value.trim();
  const port = Math.max(1, Math.min(65535, Number(portInput.value) || 47653));
  await chrome.storage.local.set({ pusulaToken: token, pusulaPort: port });
  statusBox.textContent = "Kaydedildi, bağlanılıyor…";
  chrome.runtime.sendMessage({ type: "pusula-reconnect" }, () => {
    setTimeout(refreshStatus, 400);
  });
});
