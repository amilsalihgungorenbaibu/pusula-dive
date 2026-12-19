const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..");
const roots = [
  path.join(projectRoot, "src"),
  path.join(projectRoot, "extensions")
].filter((dir) => fs.existsSync(dir));
const files = [];

function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full);
    else if (/\.(cjs|js|mjs)$/.test(entry.name)) files.push(full);
  }
}

for (const dir of roots) collect(dir);
files.sort();

let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
  if (result.status !== 0) {
    failed++;
    console.error(`Syntax check failed: ${path.relative(projectRoot, file)}`);
  }
}

if (failed > 0) process.exit(1);
console.log(`Syntax check passed for ${files.length} files.`);
