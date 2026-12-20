import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  validateMaxBudgetUsd,
  validateMaxTurns,
  validateModel,
  validateResume,
} from "./args.mjs";

const ALLOWED_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const ALLOWED_PERMISSION_MODES = new Set([
  "plan",
  "acceptEdits",
  "auto",
  "dontAsk",
  "manual",
]);

function isExistingFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveClaudeBin(env = process.env, platform = process.platform) {
  if (env.CLAUDE_BIN) {
    return env.CLAUDE_BIN;
  }
  if (platform !== "win32") {
    return "claude";
  }
  const rawPath = env.PATH ?? env.Path ?? "";
  const dirs = rawPath
    .split(";")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);

  for (const candidates of [["claude.exe"], ["claude.cmd", "claude.bat"]]) {
    for (const dir of dirs) {
      for (const name of candidates) {
        const candidate = path.win32.join(dir, name);
        if (isExistingFile(candidate)) {
          return candidate;
        }
      }
    }
  }

  return "claude";
}

const CMD_META_RE = /([()\][%!^"`<>&|;, *?])/g;

function escapeCmdCommand(arg) {
  return String(arg).replace(CMD_META_RE, "^$1");
}

function escapeCmdArg(arg, doubleEscape) {
  let out = String(arg);
  out = out.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  out = out.replace(/(?=(\\+?)?)\1$/, "$1$1");
  out = `"${out}"`;
  out = out.replace(CMD_META_RE, "^$1");
  if (doubleEscape) {
    out = out.replace(CMD_META_RE, "^$1");
  }
  return out;
}

export function buildSpawnInvocation(bin, args, platform = process.platform) {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    const command = process.env.comspec || process.env.ComSpec || "cmd.exe";
    const escapedBin = escapeCmdCommand(bin);
    const escapedArgs = args.map((arg) => escapeCmdArg(arg, true));
    const cmdLine = `"${[escapedBin, ...escapedArgs].join(" ")}"`;
    return {
      command,
      args: ["/d", "/s", "/c", cmdLine],
      options: { shell: false, windowsVerbatimArguments: true },
    };
  }
  return {
    command: bin,
    args,
    options: { shell: false },
  };
}

function spawnClaudeSync(bin, args, cwd, extra = {}) {
  const inv = buildSpawnInvocation(bin, args);
  return spawnSync(inv.command, inv.args, {
    cwd,
    windowsHide: true,
    ...inv.options,
    ...extra,
  });
}

export function checkClaudeSetup(cwd = process.cwd()) {
  const bin = resolveClaudeBin();
  const ver = spawnClaudeSync(bin, ["--version"], cwd, { encoding: "utf8" });

  if (ver.error || ver.status !== 0) {
    return {
      installed: false,
      authenticated: false,
      binary: bin,
      version: null,
      auth: null,
      error: ver.error?.message || (ver.stderr || "").trim() || "claude CLI not found in PATH",
    };
  }

  const version = (ver.stdout || "").trim();
  const authRes = spawnClaudeSync(bin, ["auth", "status"], cwd, { encoding: "utf8" });
  let auth = null;
  try {
    auth = JSON.parse((authRes.stdout || "").trim());
  } catch {
    auth = null;
  }

  const authenticated = Boolean(auth?.loggedIn) || Boolean(process.env.ANTHROPIC_API_KEY);

  return {
    installed: true,
    authenticated,
    binary: bin,
    version,
    auth,
    error: authenticated ? null : "Not logged in. Run `claude auth login` or set ANTHROPIC_API_KEY.",
  };
}

function serializeJsonSchema(jsonSchema) {
  if (typeof jsonSchema === "string") {
    try {
      const parsed = JSON.parse(jsonSchema);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const { $schema, ...rest } = parsed;
        return JSON.stringify(rest);
      }
    } catch {
      return jsonSchema;
    }
    return jsonSchema;
  }
  if (typeof jsonSchema === "object" && !Array.isArray(jsonSchema)) {
    const { $schema, ...rest } = jsonSchema;
    return JSON.stringify(rest);
  }
  return JSON.stringify(jsonSchema);
}

export function buildClaudeArgs({
  model,
  effort,
  permissionMode,
  disallowedTools,
  jsonSchema,
  resume,
  maxBudgetUsd,
  maxTurns,
  strictMcpConfig,
  disableSlashCommands,
  excludeDynamicSystemPromptSections,
  noSessionPersistence,
} = {}) {
  const args = ["-p", "--output-format", "json"];

  if (model) {
    args.push("--model", validateModel(model));
  }
  if (effort) {
    if (!ALLOWED_EFFORTS.has(effort)) {
      throw new Error(`Invalid --effort "${effort}". Expected one of: ${[...ALLOWED_EFFORTS].join(", ")}`);
    }
    args.push("--effort", effort);
  }
  if (permissionMode) {
    if (permissionMode === "bypassPermissions") {
      if (process.env.CLAUDE_PLUGIN_ALLOW_BYPASS !== "1") {
        throw new Error(
          `Permission mode "bypassPermissions" is blocked by default. Set CLAUDE_PLUGIN_ALLOW_BYPASS=1 to allow it.`,
        );
      }
    } else if (!ALLOWED_PERMISSION_MODES.has(permissionMode)) {
      throw new Error(
        `Invalid --permission-mode "${permissionMode}". Expected one of: ${[...ALLOWED_PERMISSION_MODES].join(", ")}`,
      );
    }
    args.push("--permission-mode", permissionMode);
  }
  if (disallowedTools && disallowedTools.length > 0) {
    args.push("--disallowedTools", disallowedTools.join(","));
  }
  if (jsonSchema) {
    args.push("--json-schema", serializeJsonSchema(jsonSchema));
  }
  if (typeof resume === "string" && resume.length > 0) {
    args.push("--resume", validateResume(resume));
  }
  if (maxBudgetUsd !== undefined && maxBudgetUsd !== null && maxBudgetUsd !== "") {
    args.push("--max-budget-usd", validateMaxBudgetUsd(maxBudgetUsd));
  }
  if (maxTurns !== undefined && maxTurns !== null && maxTurns !== "") {
    args.push("--max-turns", validateMaxTurns(maxTurns));
  }
  if (strictMcpConfig) {
    args.push("--strict-mcp-config");
  }
  if (disableSlashCommands) {
    args.push("--disable-slash-commands");
  }
  if (excludeDynamicSystemPromptSections) {
    args.push("--exclude-dynamic-system-prompt-sections");
  }
  if (noSessionPersistence) {
    args.push("--no-session-persistence");
  }

  return args;
}

export function parseClaudeJsonOutput(stdout) {
  const emptyDiagnostics = {
    errors: [],
    subtype: null,
    terminalReason: null,
    permissionDenials: [],
    numTurns: null,
  };
  const trimmed = (stdout || "").trim();
  if (!trimmed) {
    return { result: "", sessionId: null, structuredOutput: null, isError: false, ...emptyDiagnostics };
  }

  // Claude --output-format json emits a single JSON object (or occasionally NDJSON lines)
  let envelope = null;
  try {
    envelope = JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === "object") {
          envelope = parsed;
          break;
        }
      } catch {
        // continue
      }
    }
  }

  if (!envelope || typeof envelope !== "object") {
    return { result: trimmed, sessionId: null, structuredOutput: null, isError: false, ...emptyDiagnostics };
  }

  let structuredOutput = envelope.structured_output ?? null;
  const resultText = typeof envelope.result === "string" ? envelope.result : "";

  if (!structuredOutput && resultText) {
    const trimmedResult = resultText.trim();
    if (trimmedResult.startsWith("{") && trimmedResult.endsWith("}")) {
      try {
        structuredOutput = JSON.parse(trimmedResult);
      } catch {
        // plain text
      }
    }
  }

  return {
    result: resultText,
    sessionId: envelope.session_id || null,
    structuredOutput,
    isError: Boolean(envelope.is_error),
    costUsd: typeof envelope.total_cost_usd === "number" ? envelope.total_cost_usd : null,
    durationMs: typeof envelope.duration_ms === "number" ? envelope.duration_ms : null,
    errors: Array.isArray(envelope.errors) ? envelope.errors.map(String).filter(Boolean) : [],
    subtype: typeof envelope.subtype === "string" ? envelope.subtype : null,
    terminalReason: typeof envelope.terminal_reason === "string" ? envelope.terminal_reason : null,
    permissionDenials: Array.isArray(envelope.permission_denials) ? envelope.permission_denials : [],
    numTurns: typeof envelope.num_turns === "number" ? envelope.num_turns : null,
  };
}

/**
 * Run `claude -p --output-format json` with prompt passed on stdin.
 */
function killChildTree(child) {
  if (!child.pid) return null;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
    return null;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    return null;
  }
  const killTimer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
    }
  }, 500);
  if (typeof killTimer.unref === "function") killTimer.unref();
  return killTimer;
}

export function runClaude({ prompt, cwd, timeoutMs, ...opts }) {
  const bin = resolveClaudeBin();
  const args = buildClaudeArgs(opts);
  const inv = buildSpawnInvocation(bin, args);
  const hasTimeout = typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0;

  return new Promise((resolve, reject) => {
    const child = spawn(inv.command, inv.args, {
      cwd,
      windowsHide: true,
      ...inv.options,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timeoutTimer = null;
    let killTimer = null;

    const clearTimers = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };

    if (hasTimeout) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        killTimer = killChildTree(child);
      }, timeoutMs);
    }

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimers();
      reject(new Error(`Failed to start "${bin}": ${err.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (timedOut) {
        resolve({
          ok: false,
          timedOut: true,
          exitCode: null,
          error: `claude timed out after ${timeoutMs}ms`,
          result: "",
          sessionId: null,
          structuredOutput: null,
          isError: true,
          costUsd: null,
          durationMs: null,
          errors: [],
          subtype: null,
          terminalReason: null,
          permissionDenials: [],
          numTurns: null,
        });
        return;
      }
      const parsed = parseClaudeJsonOutput(stdout);
      if (code !== 0 || parsed.isError) {
        const rawErr =
          parsed.errors.join("; ") ||
          parsed.result.trim() ||
          stderr.trim() ||
          (parsed.terminalReason ? `Claude failed (${parsed.terminalReason})` : `claude exited with code ${code}`);
        const errMsg = rawErr.replace(/^Error:\s*/i, "").trim() || `claude exited with code ${code}`;
        resolve({
          ok: false,
          exitCode: code,
          error: errMsg,
          ...parsed,
        });
        return;
      }
      resolve({
        ok: true,
        exitCode: 0,
        error: null,
        ...parsed,
      });
    });

    child.stdin.end(prompt);
  });
}
