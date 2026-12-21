export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
export const MAX_BUDGET_RE = /^\d+(\.\d+)?$/;
export const MAX_TURNS_RE = /^[1-9]\d*$/;
const UNSAFE_ALLOWED_TOOLS_RE = /[;|&<>`$\r\n]/;

const NUMERIC_VALUE_FLAGS = new Set(["--max-budget-usd", "--gate-max-budget-usd", "--max-turns"]);
const NEGATIVE_NUMBER_RE = /^-(?:\d|\.\d)/;

const VALUE_FLAGS = new Set([
  "--base",
  "--model",
  "--effort",
  "--permission-mode",
  "--cwd",
  "--max-budget-usd",
  "--max-turns",
  "--gate-model",
  "--gate-max-budget-usd",
  "--allowedTools",
]);

const BOOL_FLAGS = new Set([
  "--background",
  "--wait",
  "--fresh",
  "--readonly",
  "--worktree",
  "--fork-session",
  "--enable-review-gate",
  "--disable-review-gate",
  "--json",
  "--help",
  "-h",
]);

export function validateModel(value) {
  if (typeof value !== "string" || !MODEL_RE.test(value)) {
    throw new Error(`Invalid --model "${value}". Expected 1-128 safe characters matching ${MODEL_RE}.`);
  }
  return value;
}

export function validateResume(value) {
  if (typeof value !== "string" || !UUID_RE.test(value)) {
    throw new Error(`Invalid --resume "${value}". Expected a valid UUID session ID.`);
  }
  return value;
}

export function validateMaxBudgetUsd(value) {
  const str = String(value);
  const num = Number(str);
  if (!MAX_BUDGET_RE.test(str) || !Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid --max-budget-usd "${value}". Expected a positive decimal number.`);
  }
  return str;
}

export function validateMaxTurns(value) {
  const str = String(value);
  if (!MAX_TURNS_RE.test(str)) {
    throw new Error(`Invalid --max-turns "${value}". Expected a positive integer.`);
  }
  return str;
}

export function validateAllowedTools(value) {
  if (typeof value !== "string" || value.trim().length === 0 || UNSAFE_ALLOWED_TOOLS_RE.test(value)) {
    throw new Error(
      `Invalid --allowedTools "${value}". Expected a non-empty value without shell control characters.`,
    );
  }
  return value.trim();
}

function validateValueFlag(flag, val) {
  if (flag === "--model" || flag === "--gate-model") return validateModel(val);
  if (flag === "--max-budget-usd" || flag === "--gate-max-budget-usd") return validateMaxBudgetUsd(val);
  if (flag === "--max-turns") return validateMaxTurns(val);
  if (flag === "--allowedTools") return validateAllowedTools(val);
  return val;
}

/**
 * Parse CLI arguments for claude-companion.
 * Supports --resume with an optional value (next token if not a flag and looks like a session id).
 */
export function parseArgs(argv) {
  const [command = "help", ...rest] = argv;
  const flags = {};
  const positional = [];

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];

    if (token === "--") {
      positional.push(...rest.slice(i + 1));
      break;
    }

    if (token === "--resume" || token === "-r") {
      const next = rest[i + 1];
      if (next && UUID_RE.test(next)) {
        flags.resume = next;
        i += 1;
      } else {
        flags.resume = true;
      }
      continue;
    }

    if (token.startsWith("--") && token.includes("=")) {
      const eq = token.indexOf("=");
      const key = token.slice(0, eq);
      const val = token.slice(eq + 1);
      if (key === "--resume") {
        flags.resume = validateResume(val);
        continue;
      }
      if (VALUE_FLAGS.has(key)) {
        flags[toCamel(key)] = validateValueFlag(key, val);
        continue;
      }
      throw new Error(`Unknown option: ${key}`);
    }

    if (VALUE_FLAGS.has(token)) {
      const next = rest[i + 1];
      const isNegativeNumber = NUMERIC_VALUE_FLAGS.has(token) && next !== undefined && NEGATIVE_NUMBER_RE.test(next);
      if (next === undefined || (next.startsWith("-") && !isNegativeNumber)) {
        throw new Error(`Missing value for ${token}`);
      }
      flags[toCamel(token)] = validateValueFlag(token, next);
      i += 1;
      continue;
    }

    if (BOOL_FLAGS.has(token)) {
      const key = token === "-h" ? "help" : toCamel(token);
      flags[key] = true;
      continue;
    }

    if (token.startsWith("-")) {
      throw new Error(`Unknown option: ${token}`);
    }

    positional.push(token);
  }

  return { command, flags, positional };
}

function toCamel(flag) {
  return flag.replace(/^--/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}
