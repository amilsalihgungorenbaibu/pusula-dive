const os = require("node:os");
const { createNativeBridge } = require("./native-bridge.cjs");
const { discoverLocalLlms } = require("./planner-provider.cjs");
const { detectLocalSttBackends, hasReadyLocalSttBackend } = require("./local-stt.cjs");

async function runDoctor({
  nativeBridge,
  hasGeminiKey = false,
  hasPlannerKey = false,
  preferences = {},
  mcpServers = [],
  routinesCount = 0,
  discoverLocalLlmsFn = discoverLocalLlms,
  detectSttFn = detectLocalSttBackends
} = {}) {
  const checks = [];
  const bridge = nativeBridge || createNativeBridge();
  const ownsBridge = !nativeBridge;

  try {
    if (bridge.isAvailable()) {
      try {
        const ping = await bridge.ping();
        let benchDetail = "";
        try {
          const b = await bridge.bench();
          const captureMs = b.captureJpegMs ?? b.captureHashMs ?? b.captureMs;
          const parts = [];
          if (Number.isFinite(captureMs)) parts.push(`yakalama ${Math.round(captureMs)}ms`);
          if (Number.isFinite(b.activeWindowUs)) parts.push(`pencere ${Math.round(b.activeWindowUs)}µs`);
          else if (Number.isFinite(b.uiaMs)) parts.push(`UIA ${Math.round(b.uiaMs)}ms`);
          if (parts.length > 0) benchDetail = ` · ${parts.join(", ")}`;
        } catch {}
        checks.push({
          id: "native",
          label: "Yerel C Motoru",
          status: "ok",
          detail: `v${ping.version || "?"} (Gizlilik Kalkanı: ${ping.privacyShield ? "etkin" : "eski derleme"})${benchDetail}`
        });
      } catch (error) {
        checks.push({ id: "native", label: "Yerel C Motoru", status: "error", detail: error.message });
      }

      try {
        const mon = await bridge.getMonitors();
        const count = Array.isArray(mon?.monitors) ? mon.monitors.length : 0;
        checks.push({
          id: "monitors",
          label: "Ekran & Çoklu Monitör",
          status: count > 0 ? "ok" : "warn",
          detail: count > 0 ? `${count} ekran algılandı` : "Monitör listesi boş"
        });
      } catch (error) {
        checks.push({ id: "monitors", label: "Ekran & Çoklu Monitör", status: "warn", detail: error.message });
      }
    } else {
      checks.push({
        id: "native",
        label: "Yerel C Motoru",
        status: "error",
        detail: "pusula-native.exe bulunamadı ('npm run build:native' çalıştır)."
      });
    }

    checks.push({
      id: "keys",
      label: "API Anahtarları (DPAPI)",
      status: hasGeminiKey || hasPlannerKey ? "ok" : "warn",
      detail: `Gemini: ${hasGeminiKey ? "kayıtlı" : "yok"} · Harici Planlayıcı (${preferences.plannerProvider || "none"}): ${hasPlannerKey ? "kayıtlı" : "yok"}`
    });

    let localLlms = [];
    try {
      localLlms = await discoverLocalLlmsFn();
    } catch {}
    checks.push({
      id: "local_llms",
      label: "Yerel LLM Sunucuları",
      status: localLlms.length > 0 ? "ok" : "info",
      detail: localLlms.length > 0
        ? localLlms.map((l) => `${l.label} (${l.models.length} model)`).join(", ")
        : "Aktif Ollama / LM Studio / llama.cpp bulunamadı"
    });

    const sttBackends = detectSttFn({
      binaryOverride: preferences.localSttBinary || "",
      modelOverride: preferences.localSttModel || "",
      endpointOverride: preferences.localSttEndpoint || ""
    });
    const sttReady = hasReadyLocalSttBackend(sttBackends);
    checks.push({
      id: "local_stt",
      label: "Yerel / Offline Ses (STT)",
      status: sttReady ? "ok" : "warn",
      detail: sttBackends.length > 0
        ? sttBackends.map((b) => `${b.engine} (${b.detail})`).join(" · ")
        : "Yerel STT motoru bulunamadı"
    });

    const blockedCount = String(preferences.privacyBlockedApps || "").split(",").map((s) => s.trim()).filter(Boolean).length;
    checks.push({
      id: "privacy",
      label: "Görsel Gizlilik Kalkanı",
      status: preferences.privacyShieldEnabled !== false ? "ok" : "warn",
      detail: preferences.privacyShieldEnabled !== false
        ? `Etkin · ${blockedCount} korumalı uygulama + odak parola maskeleme`
        : "Kapalı (parola alanları karede karartılmıyor)"
    });

    const connectedMcp = mcpServers.filter((s) => s.connected).length;
    const enabledMcp = mcpServers.filter((s) => s.enabled).length;
    checks.push({
      id: "extensions",
      label: "MCP İstemcisi & Rutinler",
      status: "ok",
      detail: `MCP: ${connectedMcp}/${enabledMcp} bağlı · Rutinler: ${routinesCount} kayıtlı · Ses Motoru: ${preferences.voiceEngine || "gemini-live"}${preferences.liveFullDuplex ? " (Full-Duplex)" : ""}`
    });
  } finally {
    if (ownsBridge) {
      await bridge.stop().catch(() => {});
    }
  }

  const errors = checks.filter((c) => c.status === "error").length;
  const warnings = checks.filter((c) => c.status === "warn").length;
  return {
    ok: errors === 0,
    errors,
    warnings,
    platform: `${process.platform} ${os.release()} (${process.arch})`,
    nodeVersion: process.version,
    generatedAt: new Date().toISOString(),
    checks
  };
}

function formatDoctorReport(report) {
  const icon = (s) => (s === "ok" ? "[OK]" : s === "warn" ? "[UYARI]" : s === "error" ? "[HATA]" : "[BİLGİ]");
  const lines = [
    `Pusula Dive Doctor Tanı Raporu (${report.generatedAt})`,
    `Sistem: ${report.platform} · Node ${report.nodeVersion}`,
    `Durum: ${report.ok ? "Sağlıklı" : `${report.errors} hata`} (${report.warnings} uyarı)`,
    ""
  ];
  for (const c of report.checks || []) {
    lines.push(`${icon(c.status)} ${c.label}: ${c.detail}`);
  }
  return lines.join("\n");
}

if (require.main === module) {
  runDoctor()
    .then((report) => {
      console.log(formatDoctorReport(report));
      process.exit(report.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(`Doctor çalıştırılamadı: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  formatDoctorReport,
  runDoctor
};
