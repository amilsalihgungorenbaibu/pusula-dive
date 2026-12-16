const test = require("node:test");
const assert = require("node:assert/strict");
const { createMcpDispatcher } = require("../src/mcp-server.cjs");

test("MCP server handles initialize, tools/list, safe shell, and blocks destructive shell", async () => {
  const dispatcher = createMcpDispatcher({
    nativeBridge: { isAvailable: () => false, stop: async () => {} }
  });
  try {
    const init = await dispatcher.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    assert.equal(init.result.serverInfo.name, "mursid-mcp");

    const listed = await dispatcher.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.ok(listed.result.tools.some((t) => t.name === "mursid_inspect_window"));
    assert.ok(listed.result.tools.some((t) => t.name === "mursid_run_command"));

    const safe = await dispatcher.handleMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "mursid_run_command", arguments: { shell: "powershell", command: "Write-Output 'mcp-ok'" } }
    });
    assert.notEqual(safe.result.isError, true);
    assert.match(safe.result.content[0].text, /mcp-ok/);

    const blocked = await dispatcher.handleMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "mursid_run_command", arguments: { shell: "powershell", command: "Remove-Item -Recurse -Force C:\\tmp" } }
    });
    assert.equal(blocked.result.isError, true);
    assert.match(blocked.result.content[0].text, /engellendi/);
  } finally {
    await dispatcher.stop();
  }
});
