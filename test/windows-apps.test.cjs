const test = require("node:test");
const assert = require("node:assert/strict");
const { findStartApp, openWindowsApp, setKnownFolders } = require("../src/core/windows-apps.cjs");

const apps = [
  { Name: "WhatsApp", AppID: "Example.WhatsApp!App" },
  { Name: "Antigravity", AppID: "Example.Antigravity!App" },
  { Name: "Antigravity IDE", AppID: "Example.IDE!App" }
];

test("Start menu application matching supports exact, alias, unambiguous partial, and rejects ambiguous names", () => {
  const extended = [
    ...apps,
    { Name: "Visual Studio Code", AppID: "Example.VSCode!App" },
    { Name: "Google Chrome", AppID: "Example.Chrome!App" }
  ];
  assert.equal(findStartApp(extended, " whatsapp ").AppID, "Example.WhatsApp!App");
  assert.equal(findStartApp(extended, "Antigravity").AppID, "Example.Antigravity!App");
  assert.equal(findStartApp(extended, "vs code").AppID, "Example.VSCode!App");
  assert.equal(findStartApp(extended, "chrome").AppID, "Example.Chrome!App");
  assert.throws(() => findStartApp(extended, "Anti"), /birden fazla/);
  assert.throws(() => findStartApp(extended, "OlmayanUygulama"), /bulunamadı/);
  assert.throws(() => findStartApp([...apps, apps[0]], "WhatsApp"), /birden fazla/);
});

test("launch uses a catalog entry and stops before launch when the session closes", async () => {
  const launched = [];
  const options = {
    listApps: async () => apps,
    launch: async (id) => launched.push(id),
    canProceed: () => true
  };
  assert.deepEqual(await openWindowsApp("WhatsApp", options), { name: "WhatsApp", requested: true });
  assert.deepEqual(launched, ["Example.WhatsApp!App"]);
  await assert.rejects(openWindowsApp("Antigravity", { ...options, canProceed: () => false }), /görüşme kapandığı/i);
  assert.deepEqual(launched, ["Example.WhatsApp!App"]);
});

test("direct launch handles Recycle Bin, shell folders, and Turkish system tools", async () => {
  const calls = [];
  const launchDirect = async (cmd, args) => calls.push([cmd, args]);
  const r1 = await openWindowsApp("Geri Dönüşüm Kutusu", { canProceed: () => true, launchDirect });
  const r2 = await openWindowsApp("shell:RecycleBinFolder", { canProceed: () => true, launchDirect });
  assert.equal(r1.method, "direct");
  assert.equal(r2.method, "direct");
  assert.deepEqual(calls, [
    ["explorer.exe", ["shell:RecycleBinFolder"]],
    ["explorer.exe", ["shell:RecycleBinFolder"]]
  ]);

  const folderCalls = [];
  const customDesktop = "C:\\Users\\Test\\OneDrive\\Desktop";
  try {
    setKnownFolders({ desktop: customDesktop });
    const r3 = await openWindowsApp("Masaüstü", {
      canProceed: () => true,
      launchDirect: async (cmd, args) => folderCalls.push([cmd, args])
    });
    assert.equal(r3.method, "direct");
    assert.deepEqual(folderCalls, [["explorer.exe", [customDesktop]]]);
  } finally {
    setKnownFolders({});
  }
});
