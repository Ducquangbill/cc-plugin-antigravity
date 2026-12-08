const VALUE_FLAGS = new Set([
  "--base",
  "--model",
  "--effort",
  "--permission-mode",
  "--cwd",
  "--max-budget-usd",
]);

const BOOL_FLAGS = new Set([
  "--background",
  "--wait",
  "--fresh",
  "--readonly",
  "--enable-review-gate",
  "--disable-review-gate",
  "--json",
  "--help",
  "-h",
]);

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
      if (next && !next.startsWith("-") && /^[a-zA-Z0-9_-]{4,}$/.test(next)) {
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
        flags.resume = val || true;
        continue;
      }
      if (VALUE_FLAGS.has(key)) {
        flags[toCamel(key)] = val;
        continue;
      }
      throw new Error(`Unknown option: ${key}`);
    }

    if (VALUE_FLAGS.has(token)) {
      const next = rest[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error(`Missing value for ${token}`);
      }
      flags[toCamel(token)] = next;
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
