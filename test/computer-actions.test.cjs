const test = require("node:test");
const assert = require("node:assert/strict");
const {
  COMPUTER_TOOL_DECLARATIONS,
  KEY_ACTIONS,
  classifyActionRisk,
  isConsequentialComputerAction,
  isCursorFreeAction,
  mapNormalizedPoint,
  normalizeComputerToolCall
} = require("../src/core/computer-actions.cjs");

test("tool calls reject unknown actions, extra fields, and out-of-range values", () => {
  assert.throws(() => normalizeComputerToolCall({ name: "unknown_tool", args: {} }));
  assert.throws(() => normalizeComputerToolCall({ name: "run_command", args: { shell: "bash", command: "whoami", purpose: "test" } }));
  assert.throws(() => normalizeComputerToolCall({ name: "click_at", args: { x: 1001, y: 1, button: "left" } }));
  assert.throws(() => normalizeComputerToolCall({ name: "click_at", args: { x: 1, y: 1, button: "middle" } }));
  assert.throws(() => normalizeComputerToolCall({ name: "press_key", args: { key: "ALT+F4", target: "pencere", purpose: "kapat" } }));
  assert.throws(() => normalizeComputerToolCall({ name: "type_text", args: { text: "metin\nENTER" } }));
  assert.throws(() => normalizeComputerToolCall({ name: "scroll", args: { direction: "down", ticks: 9 } }));
  assert.throws(() => normalizeComputerToolCall({ name: "wait_for_desktop", args: { seconds: 6 } }));
  assert.throws(() => normalizeComputerToolCall({ name: "observe_desktop", args: { waitSeconds: 6 } }));
});

test("valid actions preserve Turkish text and map normalized clicks to screen pixels", () => {
  const text = "Merhaba, ışıltılı dünya!";
  const textAction = normalizeComputerToolCall({
    name: "type_text",
    args: { text, target: "not alanı", purpose: "yerel not taslağı yaz" }
  });
  const clickAction = normalizeComputerToolCall({
    name: "click_at",
    args: { x: 500, y: 1000, button: "left", target: "uygulama simgesi", purpose: "uygulamayı aç" }
  });
  const cursorClick = normalizeComputerToolCall({
    name: "click_at",
    args: { atCursor: true, target: "Durum", purpose: "imleçle seçili yere tıkla" }
  });
  assert.equal(cursorClick.atCursor, true);
  assert.equal(cursorClick.button, "left");
  const submitType = normalizeComputerToolCall({
    name: "type_text",
    args: { text: "Merhaba", submit: true, target: "mesaj kutusu", purpose: "mesajı yaz ve gönder" }
  });
  assert.equal(submitType.submit, true);
  assert.equal(textAction.text, text);
  assert.equal(Array.from(textAction.text).length, Array.from(text).length);
  assert.deepEqual(mapNormalizedPoint(clickAction.x, clickAction.y, 1920, 1080), { x: 960, y: 1079 });
  assert.equal(clickAction.button, "left");
  assert.equal(clickAction.doubleClick, false);
});

test("keyboard and scroll proposals normalize only their validated single operation", () => {
  const keyAction = normalizeComputerToolCall({
    name: "press_key",
    args: { key: "CTRL+L", target: "tarayıcı", purpose: "adres çubuğuna odaklan" }
  });
  const scrollAction = normalizeComputerToolCall({
    name: "scroll",
    args: { direction: "down", ticks: 3, target: "sayfa", purpose: "sonraki bölümü gör" }
  });

  assert.equal(keyAction.key, "CTRL+L");
  assert.deepEqual(KEY_ACTIONS[keyAction.key], { key: "l", modifiers: ["control"] });
  assert.equal(scrollAction.direction, "down");
  assert.equal(scrollAction.ticks, 3);
});

test("HTTPS navigation is validated and consequential UI actions are classified", () => {
  const openAction = normalizeComputerToolCall({
    name: "open_url",
    args: { url: "https://example.com/path", purpose: "kullanıcının istediği siteyi aç" }
  });
  assert.equal(isConsequentialComputerAction(openAction), false);
  assert.equal(openAction.url, "https://example.com/path");
  assert.throws(() => normalizeComputerToolCall({
    name: "open_url",
    args: { url: "http://example.com", purpose: "siteyi aç" }
  }), /HTTPS/);
  assert.throws(() => normalizeComputerToolCall({
    name: "open_url",
    args: { url: "https://user:pass@example.com", purpose: "siteyi aç" }
  }), /HTTPS/);

  const click = (target, purpose) => normalizeComputerToolCall({
    name: "click_at",
    args: { x: 500, y: 500, button: "left", target, purpose }
  });
  // Unified risk matrix: destructive/payment/publish/settings require approval; normal messaging/search do not
  assert.equal(isConsequentialComputerAction(click("Yayımla düğmesi", "gönderiyi paylaş")), true);
  assert.equal(isConsequentialComputerAction(click("Satın Al", "siparişi öde")), true);
  assert.equal(isConsequentialComputerAction(click("Dosyayı Sil", "raporu sil")), true);
  assert.equal(isConsequentialComputerAction(click("Uygula", "sistem ayarlarını değiştir")), true);
  assert.equal(isConsequentialComputerAction(click("Ayarlar", "ayarları aç")), false);
  assert.equal(isConsequentialComputerAction(click("Başlat menüsü", "kaldırılacak uygulamayı ara")), false);

  const sendClick = click("küçük ok", "mesajı gönder");
  assert.equal(isConsequentialComputerAction(sendClick), false);
  assert.equal(classifyActionRisk(sendClick).level, "preflight");
  assert.equal(classifyActionRisk(sendClick).needsPreflight, true);

  assert.equal(isConsequentialComputerAction(normalizeComputerToolCall({
    name: "uia_find_and_act",
    args: { query: "Gönder", action: "invoke", purpose: "mesajı gönder" }
  })), false);
  assert.equal(isConsequentialComputerAction(normalizeComputerToolCall({
    name: "uia_find_and_act",
    args: { query: "Satın Al", action: "invoke", purpose: "ödemeyi tamamla" }
  })), true);
  assert.equal(isConsequentialComputerAction(normalizeComputerToolCall({
    name: "press_key",
    args: { key: "DELETE", target: "rapor.pdf", purpose: "dosyayı sil" }
  })), true);
  assert.equal(isConsequentialComputerAction(normalizeComputerToolCall({
    name: "press_key",
    args: { key: "DELETE", target: "Word", purpose: "seçili boşluğu sil" }
  })), false);
  assert.equal(isConsequentialComputerAction(normalizeComputerToolCall({
    name: "type_text",
    args: { text: "Uygulama adı", target: "arama alanı", purpose: "uygulamayı kaldırmak için ara" }
  })), false);
  const sendType = normalizeComputerToolCall({
    name: "type_text",
    args: { text: "Merhaba", submit: true, clearFirst: true, paceMs: 25, target: "mesaj kutusu", purpose: "mesajı gönder" }
  });
  assert.equal(isConsequentialComputerAction(sendType), false);
  assert.equal(classifyActionRisk(sendType).needsPreflight, true);
  assert.equal(isConsequentialComputerAction(normalizeComputerToolCall({
    name: "type_text",
    args: { text: "Amil Salih", submit: true, target: "YouTube arama", purpose: "kanalı ara" }
  })), false);

  const repeatKeyAction = normalizeComputerToolCall({
    name: "press_key",
    args: { key: "BACKSPACE", repeat: 3, target: "mesaj kutusu", purpose: "üç harf sil" }
  });
  assert.equal(repeatKeyAction.key, "BACKSPACE");
  assert.equal(repeatKeyAction.repeat, 3);

  const zoomScroll = normalizeComputerToolCall({
    name: "scroll",
    args: { direction: "up", ticks: 4, x: 300, y: 200, zoom: true, target: "fotoğraf", purpose: "kişiye yakınlaş" }
  });
  assert.equal(zoomScroll.zoom, true);
  assert.equal(isCursorFreeAction(zoomScroll), false);

  const unifiedScroll = normalizeComputerToolCall({
    name: "scroll",
    args: { direction: "down", steps: 4, mode: "small", x: 200, y: 500, purpose: "sohbeti kaydır" }
  });
  assert.equal(unifiedScroll.type, "scroll");
  assert.equal(unifiedScroll.steps, 4);
  assert.equal(unifiedScroll.ticks, 4);
  assert.equal(unifiedScroll.mode, "small");
  assert.equal(isCursorFreeAction(unifiedScroll), true);

  const unifiedCont = normalizeComputerToolCall({
    name: "scroll",
    args: { continuous: "start", direction: "down", speed: "slow", purpose: "yavaşça in" }
  });
  assert.equal(unifiedCont.type, "scroll");
  assert.equal(unifiedCont.continuous, "start");
  assert.equal(isCursorFreeAction(unifiedCont), true);
  assert.equal(normalizeComputerToolCall({
    name: "scroll",
    args: { continuous: "stop", purpose: "durdur" }
  }).continuous, "stop");

  const obs = normalizeComputerToolCall({ name: "observe_desktop", args: { waitSeconds: 2 } });
  assert.deepEqual(obs, { type: "observe_desktop", waitSeconds: 2 });
  assert.deepEqual(normalizeComputerToolCall({ name: "request_desktop_view", args: {} }), { type: "observe_desktop", waitSeconds: 0 });
  assert.deepEqual(normalizeComputerToolCall({ name: "wait_for_desktop", args: { seconds: 3 } }), { type: "observe_desktop", waitSeconds: 3 });

  const declaredNames = COMPUTER_TOOL_DECLARATIONS.map((d) => d.name);
  assert.equal(declaredNames.includes("scroll"), true);
  assert.equal(declaredNames.includes("observe_desktop"), true);
  assert.equal(declaredNames.includes("scroll_window"), false);
  assert.equal(declaredNames.includes("continuous_scroll"), false);
  assert.equal(declaredNames.includes("request_desktop_view"), false);
  assert.equal(declaredNames.includes("wait_for_desktop"), false);

  const uiaDouble = normalizeComputerToolCall({
    name: "uia_find_and_act",
    args: { query: "Kapat", action: "invoke", doubleClick: true, nearX: 180, nearY: 190, purpose: "gezinti bölmesini kapat" }
  });
  assert.equal(uiaDouble.doubleClick, true);
  assert.equal(uiaDouble.nearX, 180);
  assert.equal(normalizeComputerToolCall({
    name: "press_key",
    args: { key: "CTRL+H", target: "Word", purpose: "bul ve değiştir aç" }
  }).key, "CTRL+H");

  // Backward-compatible legacy scroll aliases silently map to unified type: "scroll"
  const legacySw = normalizeComputerToolCall({
    name: "scroll_window",
    args: { direction: "up", steps: 2, mode: "small", purpose: "yukarı çık" }
  });
  assert.equal(legacySw.type, "scroll");
  assert.equal(legacySw.steps, 2);
  assert.equal(isCursorFreeAction(legacySw), true);

  const cscroll = normalizeComputerToolCall({
    name: "continuous_scroll",
    args: { action: "start", direction: "down", speed: "slow", maxSeconds: 20, purpose: "dur deyinceye kadar in" }
  });
  assert.equal(cscroll.type, "scroll");
  assert.equal(cscroll.continuous, "start");
  assert.equal(cscroll.speed, "slow");
  assert.equal(isCursorFreeAction(cscroll), true);
  assert.throws(() => normalizeComputerToolCall({
    name: "continuous_scroll",
    args: { action: "start", purpose: "yönsüz" }
  }));

  const anno = normalizeComputerToolCall({
    name: "annotate_screen",
    args: { action: "add", kind: "box", x: 100, y: 200, x2: 320, y2: 280, text: "N harfi", color: "gold", purpose: "çerçeve içine al" }
  });
  assert.equal(anno.type, "annotate_screen");
  assert.equal(anno.kind, "box");
  assert.equal(isCursorFreeAction(anno), true);
  assert.equal(isConsequentialComputerAction(anno), false);
  assert.throws(() => normalizeComputerToolCall({
    name: "annotate_screen",
    args: { action: "remove", purpose: "id eksik" }
  }));
});
