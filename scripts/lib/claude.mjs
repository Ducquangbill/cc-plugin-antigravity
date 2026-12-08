import { spawn, spawnSync } from "node:child_process";

const ALLOWED_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const ALLOWED_PERMISSION_MODES = new Set([
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "manual",
  "dontAsk",
  "plan",
]);

export function resolveClaudeBin() {
  return process.env.CLAUDE_BIN || "claude";
}

function spawnOptions(cwd, extra = {}) {
  const bin = resolveClaudeBin();
  // On Windows, .cmd/.bat shims require shell: true; native .exe or Unix binaries do not.
  const needsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  return {
    cwd,
    windowsHide: true,
    shell: needsShell,
    ...extra,
  };
}

export function checkClaudeSetup(cwd = process.cwd()) {
  const bin = resolveClaudeBin();
  const ver = spawnSync(bin, ["--version"], spawnOptions(cwd, { encoding: "utf8" }));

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
  const authRes = spawnSync(bin, ["auth", "status"], spawnOptions(cwd, { encoding: "utf8" }));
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

export function buildClaudeArgs({
  model,
  effort,
  permissionMode,
  disallowedTools,
  jsonSchema,
  resume,
  maxBudgetUsd,
} = {}) {
  const args = ["-p", "--output-format", "json"];

  if (model) {
    args.push("--model", model);
  }
  if (effort) {
    if (!ALLOWED_EFFORTS.has(effort)) {
      throw new Error(`Invalid --effort "${effort}". Expected one of: ${[...ALLOWED_EFFORTS].join(", ")}`);
    }
    args.push("--effort", effort);
  }
  if (permissionMode) {
    if (!ALLOWED_PERMISSION_MODES.has(permissionMode)) {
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
    args.push("--json-schema", typeof jsonSchema === "string" ? jsonSchema : JSON.stringify(jsonSchema));
  }
  if (typeof resume === "string" && resume.length > 0) {
    args.push("--resume", resume);
  }
  if (maxBudgetUsd) {
    args.push("--max-budget-usd", String(maxBudgetUsd));
  }

  return args;
}

export function parseClaudeJsonOutput(stdout) {
  const trimmed = (stdout || "").trim();
  if (!trimmed) {
    return { result: "", sessionId: null, structuredOutput: null, isError: false };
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
    return { result: trimmed, sessionId: null, structuredOutput: null, isError: false };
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
  };
}

/**
 * Run `claude -p --output-format json` with prompt passed on stdin.
 */
export function runClaude({ prompt, cwd, ...opts }) {
  const bin = resolveClaudeBin();
  const args = buildClaudeArgs(opts);

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, spawnOptions(cwd, { stdio: ["pipe", "pipe", "pipe"] }));
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      reject(new Error(`Failed to start "${bin}": ${err.message}`));
    });
    child.on("close", (code) => {
      const parsed = parseClaudeJsonOutput(stdout);
      if (code !== 0 || parsed.isError) {
        const errMsg = parsed.result || stderr.trim() || `claude exited with code ${code}`;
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
