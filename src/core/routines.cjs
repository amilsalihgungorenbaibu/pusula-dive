const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { foldTr } = require("./local-intent.cjs");
const { classifyShellCommand, runShellCommand } = require("./shell-runner.cjs");

const MAX_ROUTINES = 40;
const MAX_STEPS_PER_ROUTINE = 15;
const MAX_WAIT_MS = 10_000;

const STARTER_ROUTINES_MD = [
  "# Pusula Dive Sesli Rutinleri",
  "# Her rutin '## Ad' başlığı ile başlar, 'tetikleyiciler:' satırı ile sesli/yazılı komutları tanımlar.",
  "# Desteklenen adımlar: open_application, open_url, system_control, manage_window, browser_tabs, press_key, wait, run_command, mcp_call",
  "",
  "## Örnek Çalışma Modu",
  "tetikleyiciler: çalışma düzenini aç, odak moduna geç",
  "- system_control: volume_set 30",
  "- open_application: VS Code",
  "- wait: 400",
  "- open_url: https://calendar.google.com",
  ""
].join("\n");

function parseStepLine(rawLine) {
  const m = rawLine.match(/^-\s*([a-z_]+)\s*:\s*(.+)$/i);
  if (!m) return null;
  const action = m[1].toLowerCase().trim();
  const value = m[2].trim();
  if (!value) return null;

  if (action === "open_application") return { kind: "open_application", args: { name: value } };
  if (action === "open_url") return { kind: "open_url", args: { url: value } };
  if (action === "press_key") return { kind: "press_key", args: { key: value.toUpperCase() } };
  if (action === "wait") {
    const ms = Math.max(50, Math.min(MAX_WAIT_MS, Number.parseInt(value, 10) || 300));
    return { kind: "wait", args: { ms } };
  }
  if (action === "system_control") {
    const parts = value.split(/\s+/);
    const sub = parts[0].toLowerCase();
    const arg = parts[1];
    if (sub === "volume_set") return { kind: "system_control", args: { action: "volume_set", value: Math.max(0, Math.min(100, Number.parseInt(arg, 10) || 0)) } };
    if (sub === "volume_delta") return { kind: "system_control", args: { action: "volume_delta", delta: Math.max(-100, Math.min(100, Number.parseInt(arg, 10) || 0)) } };
    if (sub === "volume_mute") return { kind: "system_control", args: { action: "volume_mute", mute: arg !== "false" && arg !== "0" } };
    return { kind: "system_control", args: { action: sub } };
  }
  if (action === "manage_window") {
    const parts = value.split(/\s+/);
    const sub = parts[0].toLowerCase();
    const target = parts.slice(1).join(" ").trim();
    if (!target) return null;
    return { kind: "manage_window", args: { action: sub, target } };
  }
  if (action === "browser_tabs") {
    const parts = value.split(/\s+/);
    const sub = parts[0].toLowerCase();
    const rest = parts.slice(1).join(" ").trim();
    return { kind: "browser_tabs", args: { action: sub, ...(rest ? { query: rest } : {}) } };
  }
  if (action === "run_command") {
    return { kind: "run_command", args: { shell: "powershell", command: value } };
  }
  if (action === "mcp_call") {
    const split = value.match(/^([a-z0-9_-]+)\/([a-z0-9_.-]+)(?:\s+([\s\S]+))?$/i);
    if (!split) return null;
    let parsedArgs = {};
    if (split[3]) {
      try {
        parsedArgs = JSON.parse(split[3]);
      } catch {
        return null;
      }
    }
    return { kind: "mcp_call", args: { server: split[1], tool: split[2], arguments: parsedArgs } };
  }
  return null;
}

function parseRoutinesMarkdown(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const routines = [];
  let current = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("# ") || line.startsWith("<!--")) continue;
    if (line.startsWith("## ")) {
      if (current && current.triggers.length > 0 && current.steps.length > 0) {
        routines.push(current);
        if (routines.length >= MAX_ROUTINES) break;
      }
      current = {
        name: line.slice(3).trim().slice(0, 80),
        triggers: [],
        steps: []
      };
      continue;
    }
    if (!current) continue;
    const trigMatch = line.match(/^(?:tetikleyiciler|tetikleyici|triggers?)\s*:\s*(.+)$/i);
    if (trigMatch) {
      const parts = trigMatch[1].split(/[,;|]/).map((s) => s.trim()).filter((s) => s.length >= 2);
      for (const p of parts) {
        if (current.triggers.length < 12) current.triggers.push(p);
      }
      continue;
    }
    if (line.startsWith("-") && current.steps.length < MAX_STEPS_PER_ROUTINE) {
      const step = parseStepLine(line);
      if (step) current.steps.push(step);
    }
  }
  if (current && current.triggers.length > 0 && current.steps.length > 0 && routines.length < MAX_ROUTINES) {
    routines.push(current);
  }
  return routines;
}

function matchRoutine(routines, spokenText) {
  if (!Array.isArray(routines) || routines.length === 0) return null;
  const cleaned = foldTr(String(spokenText || "")).replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length < 3) return null;
  let best = null;
  for (const routine of routines) {
    for (const trig of routine.triggers || []) {
      const normTrig = foldTr(trig).replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
      if (normTrig.length < 3) continue;
      const exact = cleaned === normTrig;
      const phrase = !exact && (` ${cleaned} `.includes(` ${normTrig} `) && cleaned.length <= normTrig.length + 22);
      if (exact || phrase) {
        const score = (exact ? 1000 : 500) + normTrig.length;
        if (!best || score > best.score) best = { routine, trigger: trig, score };
      }
    }
  }
  return best ? best.routine : null;
}

async function executeRoutine(routine, deps = {}) {
  if (!routine || !Array.isArray(routine.steps) || routine.steps.length === 0) {
    return { ok: false, reply: "Çalıştırılacak rutin adımı bulunamadı." };
  }
  const executed = [];
  for (const step of routine.steps) {
    if (deps.signal?.aborted) {
      return { ok: false, aborted: true, stepsCompleted: executed.length, reply: `"${routine.name}" rutini durduruldu.` };
    }
    if (step.kind === "wait") {
      await new Promise((resolve) => setTimeout(resolve, step.args.ms));
      executed.push({ kind: "wait", ok: true });
      continue;
    }
    if (step.kind === "run_command") {
      const cls = classifyShellCommand(step.args.command, step.args.shell);
      if (cls.requiresConfirmation) {
        if (typeof deps.confirmAction !== "function") {
          return { ok: false, stepsCompleted: executed.length, reply: `Rutin adımı onay gerektirdiği için durduruldu: ${cls.reason}` };
        }
        const ok = await deps.confirmAction({
          action: { type: "run_command", shell: step.args.shell, command: step.args.command, purpose: `Rutin: ${routine.name}` },
          reason: cls.reason
        });
        if (!ok) return { ok: false, cancelled: true, stepsCompleted: executed.length, reply: `"${routine.name}" rutini kullanıcı tarafından iptal edildi.` };
      }
      const res = await runShellCommand({
        shell: step.args.shell,
        command: step.args.command,
        secrets: deps.secrets || [],
        signal: deps.signal
      });
      executed.push({ kind: "run_command", ok: res.ok });
      continue;
    }
    if (step.kind === "mcp_call") {
      if (!deps.mcpClient || typeof deps.mcpClient.callTool !== "function") {
        return { ok: false, stepsCompleted: executed.length, reply: "Rutin MCP adımı için MCP istemcisi bağlı değil." };
      }
      const res = await deps.mcpClient.callTool(step.args.server, step.args.tool, step.args.arguments, { secrets: deps.secrets || [] });
      executed.push({ kind: "mcp_call", ok: res.ok });
      continue;
    }
    if (typeof deps.executeParsedIntent === "function") {
      const res = await deps.executeParsedIntent(
        { kind: step.kind, args: step.args, label: `${routine.name}: ${step.kind}`, confidence: 1 },
        deps
      );
      if (res?.cancelled) {
        return { ok: false, cancelled: true, stepsCompleted: executed.length, reply: `"${routine.name}" rutini iptal edildi.` };
      }
      executed.push({ kind: step.kind, ok: res?.ok !== false });
    }
  }
  return {
    ok: true,
    routine: routine.name,
    stepsCompleted: executed.length,
    reply: `"${routine.name}" rutini tamamlandı (${executed.length} adım).`
  };
}

function createRoutineStore(filePath) {
  let cachedMarkdown = "";
  let cachedRoutines = [];
  let loaded = false;

  async function ensureStarterFile() {
    if (!filePath) return STARTER_ROUTINES_MD;
    try {
      return await fs.readFile(filePath, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, STARTER_ROUTINES_MD, { encoding: "utf8" });
      return STARTER_ROUTINES_MD;
    }
  }

  async function load({ force = false } = {}) {
    if (loaded && !force) return { markdown: cachedMarkdown, routines: cachedRoutines };
    cachedMarkdown = filePath ? await ensureStarterFile() : cachedMarkdown;
    cachedRoutines = parseRoutinesMarkdown(cachedMarkdown);
    loaded = true;
    return { markdown: cachedMarkdown, routines: cachedRoutines };
  }

  async function save(markdown) {
    const clean = String(markdown || "").slice(0, 64_000);
    cachedMarkdown = clean;
    cachedRoutines = parseRoutinesMarkdown(clean);
    loaded = true;
    if (filePath) {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmp, clean, { encoding: "utf8", flag: "wx" });
        await fs.rename(tmp, filePath);
      } catch (error) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
    }
    return { markdown: cachedMarkdown, routines: cachedRoutines };
  }

  return Object.freeze({
    load,
    save,
    ensureStarterFile,
    getPath: () => filePath || "",
    match: async (text) => {
      const { routines } = await load();
      return matchRoutine(routines, text);
    }
  });
}

module.exports = {
  STARTER_ROUTINES_MD,
  createRoutineStore,
  executeRoutine,
  matchRoutine,
  parseRoutinesMarkdown,
  parseStepLine
};
