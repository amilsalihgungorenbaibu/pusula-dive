const test = require("node:test");
const assert = require("node:assert/strict");
const {
  executeDesktopAction,
  isConsequentialComputerAction,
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
  const typedCodePoints = [];
  const robot = {
    getScreenSize: () => ({ width: 1920, height: 1080 }),
    unicodeTap: (codePoint) => typedCodePoints.push(codePoint),
    moveMouse: (x, y) => { robot.position = [x, y]; },
    mouseClick: (button) => { robot.button = button; }
  };

  assert.deepEqual(executeDesktopAction(textAction, robot), { characters: Array.from(text).length });
  assert.deepEqual(typedCodePoints, Array.from(text, (character) => character.codePointAt(0)));
  assert.deepEqual(executeDesktopAction(clickAction, robot), { x: 960, y: 1079, doubleClick: false });
  assert.deepEqual(robot.position, [960, 1079]);
  assert.equal(robot.button, "left");
});

test("clicks stop when screen resolution no longer matches the inspected frame", () => {
  const action = normalizeComputerToolCall({
    name: "click_at",
    args: { x: 500, y: 500, button: "left", target: "arama alanı", purpose: "aramayı aç" }
  });
  let clicked = false;
  const robot = {
    getScreenSize: () => ({ width: 1920, height: 1080 }),
    moveMouse() { clicked = true; },
    mouseClick() { clicked = true; }
  };

  assert.throws(
    () => executeDesktopAction(action, robot, { expectedScreenSize: { width: 1280, height: 720 } }),
    /Ekran çözünürlüğü değişti/
  );
  assert.equal(clicked, false);
});

test("keyboard and scroll proposals execute only their validated single operation", () => {
  const calls = [];
  const robot = {
    getScreenSize: () => ({ width: 1920, height: 1080 }),
    keyTap: (...args) => calls.push(["keyTap", ...args]),
    scrollMouse: (...args) => calls.push(["scrollMouse", ...args])
  };
  const keyAction = normalizeComputerToolCall({
    name: "press_key",
    args: { key: "CTRL+L", target: "tarayıcı", purpose: "adres çubuğuna odaklan" }
  });
  const scrollAction = normalizeComputerToolCall({
    name: "scroll",
    args: { direction: "down", ticks: 3, target: "sayfa", purpose: "sonraki bölümü gör" }
  });

  executeDesktopAction(keyAction, robot);
  executeDesktopAction(scrollAction, robot);

  assert.deepEqual(calls, [
    ["keyTap", "l", ["control"]],
    ["scrollMouse", 0, -3]
  ]);
});

test("unmodified keys use the one-argument RobotJS signature", () => {
  const calls = [];
  const robot = {
    getScreenSize: () => ({ width: 1920, height: 1080 }),
    keyTap(...args) {
      if (args.length === 2 && args[1] === undefined) throw new Error("Invalid key flag specified");
      calls.push(args);
    }
  };
  for (const key of ["ESC", "ENTER"]) {
    executeDesktopAction(normalizeComputerToolCall({
      name: "press_key", args: { key, target: "menü", purpose: "menüyü kapat" }
    }), robot);
  }
  assert.deepEqual(calls, [["escape"], ["enter"]]);
});

test("HTTPS navigation is validated and consequential UI actions are classified", async () => {
  const openAction = normalizeComputerToolCall({
    name: "open_url",
    args: { url: "https://example.com/path", purpose: "kullanıcının istediği siteyi aç" }
  });
  const opened = [];
  assert.equal(isConsequentialComputerAction(openAction), false);
  assert.deepEqual(
    await executeDesktopAction(openAction, { getScreenSize: () => ({ width: 1920, height: 1080 }) }, {
      openExternal: async (url) => opened.push(url)
    }),
    { url: "https://example.com/path" }
  );
  assert.deepEqual(opened, ["https://example.com/path"]);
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
  assert.equal(isConsequentialComputerAction(click("Yayımla düğmesi", "gönderiyi paylaş")), true);
  assert.equal(isConsequentialComputerAction(click("küçük ok", "mesajı gönder")), true);
  assert.equal(isConsequentialComputerAction(click("Ayarlar", "ayarları aç")), false);
  assert.equal(isConsequentialComputerAction(click("Uygula", "sistem ayarlarını değiştir")), true);
  assert.equal(isConsequentialComputerAction(click("Başlat menüsü", "kaldırılacak uygulamayı ara")), false);
  assert.equal(isConsequentialComputerAction(normalizeComputerToolCall({
    name: "type_text",
    args: { text: "Uygulama adı", target: "arama alanı", purpose: "uygulamayı kaldırmak için ara" }
  })), false);
});
