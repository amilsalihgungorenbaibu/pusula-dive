const { createFunctionDeclarations } = require("./session-config.cjs");

function buildComputerControlContextUpdate(enabled) {
  if (typeof enabled !== "boolean") {
    throw new TypeError("Bilgisayar kontrolü durumu mantıksal olmalı.");
  }
  if (!enabled) {
    return { tools: { tools: [] } };
  }
  return {
    tools: {
      tools: [{
        functionDeclarations: createFunctionDeclarations()
      }]
    }
  };
}

function sendComputerControlContextUpdate(connection, enabled) {
  if (!connection || typeof connection.sendContextUpdate !== "function") return false;
  try {
    connection.sendContextUpdate(buildComputerControlContextUpdate(enabled));
    return true;
  } catch {
    return false;
  }
}

module.exports = { buildComputerControlContextUpdate, sendComputerControlContextUpdate };
