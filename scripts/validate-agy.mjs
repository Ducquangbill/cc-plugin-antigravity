import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSpawnInvocation, resolveBinOnPath } from "./lib/claude.mjs";
import { validatePlugin } from "./validate-plugin.mjs";

const ROOT_AGENTS_WARNING_RE = /never loaded:\s*plugins load rules only from rules\//i;

export function filterAgyFindings(findings) {
  return findings.filter((finding) => {
    if (!finding || typeof finding !== "object") return true;
    if (finding.severity === "note") return false;
    if (
      finding.severity === "warning" &&
      finding.file === "AGENTS.md" &&
      typeof finding.message === "string" &&
      ROOT_AGENTS_WARNING_RE.test(finding.message)
    ) {
      return false;
    }
    return true;
  });
}

function runValidateAgy(rootDir) {
  const structure = validatePlugin(rootDir);
  if (!structure.ok) {
    for (const err of structure.errors) {
      console.error(`ERROR: ${err}`);
    }
    return 1;
  }

  const bin = resolveBinOnPath("agy");
  const inv = buildSpawnInvocation(bin, ["plugin", "validate", "--json", "."]);
  const res = spawnSync(inv.command, inv.args, {
    cwd: rootDir,
    encoding: "utf8",
    windowsHide: true,
    ...inv.options,
  });

  if (res.error) {
    console.error(`ERROR: Failed to run agy CLI: ${res.error.message}`);
    return 1;
  }

  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim() || `exit code ${res.status}`;
    console.error(`ERROR: agy plugin validate failed: ${detail}`);
    return 1;
  }

  let parsed;
  try {
    parsed = JSON.parse((res.stdout || "").trim());
  } catch (err) {
    console.error(`ERROR: Invalid JSON from agy plugin validate: ${err.message}`);
    return 1;
  }

  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.findings)) {
    console.error("ERROR: agy plugin validate JSON output missing findings array");
    return 1;
  }

  const remaining = filterAgyFindings(parsed.findings);
  if (remaining.length > 0) {
    for (const finding of remaining) {
      console.error(`${String(finding.severity || "error").toUpperCase()} [${finding.file || "unknown"}]: ${finding.message || JSON.stringify(finding)}`);
    }
    return 1;
  }

  console.log("Plugin structure and agy validation passed.");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  process.exitCode = runValidateAgy(rootDir);
}
