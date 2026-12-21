import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  UUID_RE,
  validateAllowedTools,
  validateMaxBudgetUsd,
  validateMaxTurns,
  validateModel,
  validateResume,
} from "./args.mjs";

const ALLOWED_OUTPUT_FORMATS = new Set(["json", "stream-json"]);

const ALLOWED_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const ALLOWED_PERMISSION_MODES = new Set([
  "plan",
  "acceptEdits",
  "auto",
  "dontAsk",
  "manual",
]);

export const REVIEW_ISOLATION_OPTS = {
  permissionMode: "plan",
  disallowedTools: ["Bash", "Edit", "Write", "NotebookEdit"],
  strictMcpConfig: true,
  disableSlashCommands: true,
  excludeDynamicSystemPromptSections: true,
};

function isExistingFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveBinOnPath(baseName, env = process.env, platform = process.platform) {
  if (platform !== "win32") {
    return baseName;
  }
  const rawPath = env.PATH ?? env.Path ?? "";
  const dirs = rawPath
    .split(";")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);

  for (const candidates of [[`${baseName}.exe`], [`${baseName}.cmd`, `${baseName}.bat`]]) {
    for (const dir of dirs) {
      for (const name of candidates) {
        const candidate = path.win32.join(dir, name);
        if (isExistingFile(candidate)) {
          return candidate;
        }
      }
    }
  }

  return baseName;
}

export function resolveClaudeBin(env = process.env, platform = process.platform) {
  if (env.CLAUDE_BIN) {
    return env.CLAUDE_BIN;
  }
  return resolveBinOnPath("claude", env, platform);
}

const CMD_META_RE = /([()\][%!^"`<>&|;, *?])/g;

function escapeCmdCommand(arg) {
  return String(arg).replace(CMD_META_RE, "^$1");
}

function escapeCmdArg(arg) {
  let out = String(arg);
  out = out.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  out = out.replace(/(?=(\\+?)?)\1$/, "$1$1");
  out = `"${out}"`;
  out = out.replace(CMD_META_RE, "^$1");
  out = out.replace(CMD_META_RE, "^$1");
  return out;
}

export function buildSpawnInvocation(bin, args, platform = process.platform) {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    const command = process.env.comspec || process.env.ComSpec || "cmd.exe";
    const escapedBin = escapeCmdCommand(bin);
    const escapedArgs = args.map((arg) => escapeCmdArg(arg));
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

export function supportsPermissionPromptsFlag(versionStr) {
  if (typeof versionStr !== "string") return false;
  const match = versionStr.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return false;
  const [, maj, min, pat] = match.map(Number);
  if (maj !== 2) return maj > 2;
  if (min !== 1) return min > 1;
  return pat >= 259;
}

export function getClaudeVersion(cwd = process.cwd()) {
  const bin = resolveClaudeBin();
  const ver = spawnClaudeSync(bin, ["--version"], cwd, { encoding: "utf8" });
  if (ver.error || ver.status !== 0) {
    return null;
  }
  return (ver.stdout || "").trim() || null;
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

export function validatePermissionMode(permissionMode) {
  if (!permissionMode) return;
  if (permissionMode === "bypassPermissions") {
    if (process.env.CLAUDE_PLUGIN_ALLOW_BYPASS !== "1") {
      throw new Error(
        `Permission mode "bypassPermissions" is blocked by default. Set CLAUDE_PLUGIN_ALLOW_BYPASS=1 to allow it.`,
      );
    }
    return;
  }
  if (!ALLOWED_PERMISSION_MODES.has(permissionMode)) {
    throw new Error(
      `Invalid --permission-mode "${permissionMode}". Expected one of: ${[...ALLOWED_PERMISSION_MODES].join(", ")}`,
    );
  }
}

export function buildClaudeArgs({
  outputFormat = "json",
  model,
  effort,
  permissionMode,
  disallowedTools,
  allowedTools,
  jsonSchema,
  resume,
  sessionId,
  sessionName,
  worktree,
  forkSession,
  permissionPromptsNone,
  maxBudgetUsd,
  maxTurns,
  strictMcpConfig,
  disableSlashCommands,
  excludeDynamicSystemPromptSections,
  noSessionPersistence,
} = {}) {
  if (!ALLOWED_OUTPUT_FORMATS.has(outputFormat)) {
    throw new Error(`Invalid --output-format "${outputFormat}". Expected one of: ${[...ALLOWED_OUTPUT_FORMATS].join(", ")}`);
  }
  const args = ["-p", "--output-format", outputFormat];
  if (outputFormat === "stream-json") {
    args.push("--verbose");
  }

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
    validatePermissionMode(permissionMode);
    args.push("--permission-mode", permissionMode);
  }
  if (disallowedTools && disallowedTools.length > 0) {
    args.push("--disallowedTools", disallowedTools.join(","));
  }
  if (allowedTools !== undefined && allowedTools !== null && allowedTools !== "") {
    const raw = Array.isArray(allowedTools) ? allowedTools.join(",") : allowedTools;
    if (raw) {
      args.push("--allowedTools", validateAllowedTools(raw));
    }
  }
  if (jsonSchema) {
    args.push("--json-schema", serializeJsonSchema(jsonSchema));
  }
  if (typeof resume === "string" && resume.length > 0) {
    args.push("--resume", validateResume(resume));
  }
  if (sessionId !== undefined && sessionId !== null && sessionId !== "") {
    if (typeof sessionId !== "string" || !UUID_RE.test(sessionId)) {
      throw new Error(`Invalid --session-id "${sessionId}". Expected a valid UUID session ID.`);
    }
    args.push("--session-id", sessionId);
  }
  if (typeof sessionName === "string" && sessionName.trim().length > 0) {
    args.push("--name", sessionName.trim());
  }
  if (worktree) {
    args.push("--worktree");
  }
  if (forkSession) {
    args.push("--fork-session");
  }
  if (permissionPromptsNone) {
    args.push("--permission-prompts", "none");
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

const EMPTY_DIAGNOSTICS = {
  errors: [],
  subtype: null,
  terminalReason: null,
  permissionDenials: [],
  numTurns: null,
};

function extractEnvelope(envelope) {
  let structuredOutput = envelope.structured_output ?? null;
  const resultText = typeof envelope.result === "string" ? envelope.result : "";

  if (!structuredOutput && resultText) {
    const trimmedResult = resultText.trim();
    if (trimmedResult.startsWith("{") && trimmedResult.endsWith("}")) {
      try {
        structuredOutput = JSON.parse(trimmedResult);
      } catch {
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
    errors: Array.isArray(envelope.errors)
      ? envelope.errors.filter((entry) => entry !== null && entry !== undefined).map(String).filter(Boolean)
      : [],
    subtype: typeof envelope.subtype === "string" ? envelope.subtype : null,
    terminalReason: typeof envelope.terminal_reason === "string" ? envelope.terminal_reason : null,
    permissionDenials: Array.isArray(envelope.permission_denials) ? envelope.permission_denials : [],
    numTurns: typeof envelope.num_turns === "number" ? envelope.num_turns : null,
  };
}

export function parseClaudeJsonOutput(stdout) {
  const trimmed = (stdout || "").trim();
  if (!trimmed) {
    return { result: "", sessionId: null, structuredOutput: null, isError: false, ...EMPTY_DIAGNOSTICS };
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
    return { result: trimmed, sessionId: null, structuredOutput: null, isError: false, ...EMPTY_DIAGNOSTICS };
  }

  return extractEnvelope(envelope);
}

function summarizeProgressText(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const last = lines[lines.length - 1] || "";
  return last.length > 120 ? `${last.slice(0, 117)}...` : last;
}

export function createStreamJsonParser(onProgress) {
  let buffer = "";
  let partialOutput = "";
  let progress = null;
  let model = null;
  let costUsd = null;
  let sessionId = null;
  let resultEnvelope = null;

  const notify = () => {
    if (typeof onProgress !== "function") return;
    try {
      onProgress({ progress, partialOutput, model, costUsd, sessionId });
    } catch {
    }
  };

  const processLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!event || typeof event !== "object") return;

    if (typeof event.session_id === "string" && event.session_id) {
      sessionId = event.session_id;
    }
    if (typeof event.total_cost_usd === "number") {
      costUsd = event.total_cost_usd;
    } else if (typeof event.cost_usd === "number") {
      costUsd = event.cost_usd;
    }

    if (event.type === "system") {
      if (typeof event.model === "string" && event.model) {
        model = event.model;
      }
      if (!progress) {
        progress = model ? `Started (${model})` : event.subtype ? `System: ${event.subtype}` : "Started";
      }
      notify();
      return;
    }

    if (event.type === "assistant") {
      const msgModel = event.message?.model || event.model;
      if (typeof msgModel === "string" && msgModel) {
        model = msgModel;
      }
      const content = event.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== "object") continue;
          if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
            partialOutput = partialOutput ? `${partialOutput}\n${block.text}` : block.text;
            const snippet = summarizeProgressText(block.text);
            if (snippet) progress = snippet;
          } else if (block.type === "tool_use" && typeof block.name === "string" && block.name) {
            progress = `Tool: ${block.name}`;
          }
        }
      }
      notify();
      return;
    }

    if (event.type === "result") {
      if (typeof event.model === "string" && event.model) {
        model = event.model;
      }
      resultEnvelope = event;
      return;
    }

    if (!resultEnvelope && ("is_error" in event || "result" in event || "structured_output" in event)) {
      resultEnvelope = event;
    }
  };

  return {
    push(chunk) {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        processLine(line);
      }
    },
    flush() {
      if (buffer.trim()) {
        processLine(buffer);
      }
      buffer = "";
    },
    getResult() {
      if (resultEnvelope) {
        const extracted = extractEnvelope(resultEnvelope);
        return {
          ...extracted,
          sessionId: extracted.sessionId || sessionId || null,
          costUsd: extracted.costUsd ?? costUsd,
          model,
          partialOutput,
          progress,
          hasResultEvent: true,
        };
      }
      return {
        result: partialOutput,
        sessionId,
        structuredOutput: null,
        isError: false,
        costUsd,
        durationMs: null,
        ...EMPTY_DIAGNOSTICS,
        model,
        partialOutput,
        progress,
        hasResultEvent: false,
      };
    },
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

export function runClaude({ prompt, cwd, onProgress, timeoutMs, ...opts }) {
  const outputFormat = opts.outputFormat || "json";
  const isStream = outputFormat === "stream-json";
  const bin = resolveClaudeBin();
  const args = buildClaudeArgs({ ...opts, outputFormat });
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
    const parser = isStream ? createStreamJsonParser(onProgress) : null;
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
      if (parser) {
        parser.push(chunk);
      }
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
          ...EMPTY_DIAGNOSTICS,
        });
        return;
      }
      let parsed;
      if (parser) {
        parser.flush();
        parsed = parser.getResult();
        if (!parsed.hasResultEvent && !parsed.partialOutput && stdout.trim()) {
          const fallback = parseClaudeJsonOutput(stdout);
          parsed = {
            ...fallback,
            model: parsed.model,
            partialOutput: parsed.partialOutput,
            progress: parsed.progress,
            sessionId: fallback.sessionId || parsed.sessionId,
            costUsd: fallback.costUsd ?? parsed.costUsd,
            hasResultEvent: false,
          };
        }
      } else {
        parsed = parseClaudeJsonOutput(stdout);
      }
      if (code !== 0 || parsed.isError) {
        const resultErr = !parser || parsed.hasResultEvent ? parsed.result.trim() : "";
        const rawErr =
          parsed.errors.join("; ") ||
          resultErr ||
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
