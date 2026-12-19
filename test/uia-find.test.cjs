const test = require("node:test");
const assert = require("node:assert/strict");
const { findAndAct } = require("../src/core/uia-find.cjs");

const notFound = () => new Error("Eslestirilen UIA ogesi bulunamadi.");

test("UIA fallback resolves accented and punctuated names without guessing", async () => {
  const calls = [];
  const bridge = {
    uiaFindAct: async (args) => {
      calls.push(args);
      if (calls.length === 1) throw notFound();
      return { matched: true, name: args.query };
    },
    getUiaTree: async () => ({
      hwnd: 123, elements: [{ name: "Hemrâzu’l-Esrâr", enabled: true }]
    })
  };
  const result = await findAndAct(bridge, { query: "hemrazülesrar", action: "invoke" });
  assert.equal(result.name, "Hemrâzu’l-Esrâr");
  assert.equal(calls[1].hwnd, 123);
});

test("UIA fallback handles labels with trailing metadata", async () => {
  let count = 0;
  const bridge = {
    uiaFindAct: async (args) => {
      if (++count === 1) throw notFound();
      return { name: args.query };
    },
    getUiaTree: async () => ({
      hwnd: 2, elements: [{ name: "Örnek Grup 17:36", enabled: true }]
    })
  };
  assert.equal((await findAndAct(bridge, { query: "ornek grup", action: "invoke" })).name, "Örnek Grup 17:36");
});

test("UIA fallback refuses ambiguity, truncation and cancelled sessions", async () => {
  let actions = 0;
  const bridge = {
    uiaFindAct: async () => { actions++; throw notFound(); },
    getUiaTree: async () => ({ hwnd: 3, elements: [
      { name: "Örnek Grup 12:00", enabled: true }, { name: "Örnek Grup 13:00", enabled: true }
    ] })
  };
  await assert.rejects(findAndAct(bridge, { query: "ornek grup", action: "invoke" }), /birden fazla/);
  bridge.getUiaTree = async () => ({ hwnd: 3, elements: Array(200).fill({ name: "Başka", enabled: true }) });
  await assert.rejects(findAndAct(bridge, { query: "ornek grup", action: "invoke" }), /çok fazla/);
  bridge.getUiaTree = async () => ({ hwnd: 3, elements: [{ name: "Örnek Grup", enabled: true }] });
  await assert.rejects(findAndAct(bridge, { query: "ornek grup", action: "invoke" }, { canProceed: () => false }), /kontrolü kapandığı/);
  assert.equal(actions, 3);
});

test("UIA fallback preserves unrelated errors and reports no match", async () => {
  const bridge = {
    uiaFindAct: async () => { throw new Error("Motor yanıt vermedi"); },
    getUiaTree: async () => { throw new Error("Aranmamalı"); }
  };
  await assert.rejects(findAndAct(bridge, { query: "Örnek", action: "invoke" }), /Motor yanıt vermedi/);
  bridge.uiaFindAct = async () => { throw notFound(); };
  bridge.getUiaTree = async () => ({ hwnd: 1, elements: [{ name: "Örnek", enabled: false }] });
  await assert.rejects(findAndAct(bridge, { query: "Ornek", action: "invoke" }), /eşleşen öğe bulunamadı/);
});

test("UIA fallback resolves ASR-corrupted names via fuzzy scoring even in large trees", async () => {
  const calls = [];
  const bridge = {
    uiaFindAct: async (args) => {
      calls.push(args);
      if (calls.length === 1) throw notFound();
      return { matched: true, name: args.query };
    },
    getUiaTree: async () => ({
      hwnd: 42,
      elements: [
        ...Array(199).fill({ name: "Başka Sohbet", enabled: true }),
        { name: "Telya Sitesi Yöneticiliği 14:20", enabled: true }
      ]
    })
  };
  const result = await findAndAct(bridge, { query: "Telia sitesi yoneticiligi", action: "invoke" });
  assert.equal(result.name, "Telya Sitesi Yöneticiliği 14:20");
});

test("UIA fallback resolves Turkish stem variants such as Arsivdeki mesajlar -> Arsivlenmis", async () => {
  const calls = [];
  const bridge = {
    uiaFindAct: async (args) => {
      calls.push(args);
      if (calls.length === 1) throw notFound();
      return { matched: true, name: args.query };
    },
    getUiaTree: async () => ({
      hwnd: 55,
      elements: [
        { name: "Sohbetler", enabled: true },
        { name: "Arşivlenmiş", enabled: true }
      ]
    })
  };
  const result = await findAndAct(bridge, { query: "Arşivdeki mesajlar", action: "invoke" });
  assert.equal(result.name, "Arşivlenmiş");
});

test("UIA fallback supports set_value, toggle, select, and focus when occurrence is 1", async () => {
  for (const action of ["set_value", "toggle", "select", "focus"]) {
    const calls = [];
    const treeArgs = [];
    const bridge = {
      uiaFindAct: async (args) => {
        calls.push(args);
        if (calls.length === 1) throw notFound();
        return { matched: true, name: args.query, action: args.action };
      },
      getUiaTree: async (opts) => {
        treeArgs.push(opts);
        return {
          hwnd: 77,
          elements: [
            { name: "Arama Kutusu", role: "text", enabled: true },
            { name: "Arama Kutusu", role: "textbox", enabled: true },
            { name: "Bildirimleri Aç", role: "checkbox", enabled: true }
          ]
        };
      }
    };
    const query = action === "set_value" ? "Arama kutusu" : "Bildirimleri ac";
    const res = await findAndAct(bridge, {
      query,
      action,
      ...(action === "set_value" ? { text: "merhaba" } : {}),
      occurrence: 1,
      originX: 1920,
      originY: 0,
      screenW: 1280,
      screenH: 1024
    });
    assert.equal(res.matched, true);
    assert.equal(res.action, action);
    assert.equal(calls.length, 2);
    assert.equal(treeArgs[0].originX, 1920);
    assert.equal(treeArgs[0].screenW, 1280);
  }

  const noFallbackBridge = {
    uiaFindAct: async () => { throw notFound(); },
    getUiaTree: async () => { throw new Error("Aranmamalı"); }
  };
  await assert.rejects(
    findAndAct(noFallbackBridge, { query: "Liste", action: "scroll", occurrence: 1 }),
    /Eslestirilen UIA ogesi bulunamadi/
  );
  await assert.rejects(
    findAndAct(noFallbackBridge, { query: "Arama", action: "set_value", text: "x", occurrence: 2 }),
    /Eslestirilen UIA ogesi bulunamadi/
  );
});
