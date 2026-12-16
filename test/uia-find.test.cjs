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
