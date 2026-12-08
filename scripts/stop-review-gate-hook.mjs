#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runClaude } from "./lib/claude.mjs";
import { collectReviewContext } from "./lib/git.mjs";
import { loadConfig } from "./lib/jobs.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");

function readStdinJson() {
  const raw = fs.readFileSync(0, "utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function emit(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

export function parseGateResponse(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return { block: false, reason: null };

  const firstLine = text.split(/\r?\n/, 1)[0].trim();
  if (firstLine.startsWith("BLOCK:")) {
    const detail = firstLine.slice("BLOCK:".length).trim() || text;
    return {
      block: true,
      reason: `Claude review gate blocked stop — fix these issues first: ${detail}`,
    };
  }
  return { block: false, reason: null };
}

async function main() {
  const input = readStdinJson();
  const cwd = input.cwd || (Array.isArray(input.workspacePaths) && input.workspacePaths[0]) || process.cwd();

  const config = loadConfig(cwd);
  if (!config.stopReviewGate) {
    emit({});
    return;
  }

  // Only gate normal turn completions, and never loop on an active Stop continuation.
  if (input.continuationActive === true) {
    emit({});
    return;
  }
  if (input.terminationReason && input.terminationReason !== "NO_TOOL_CALL") {
    emit({});
    return;
  }

  let ctx;
  try {
    ctx = collectReviewContext(cwd);
  } catch {
    emit({});
    return;
  }

  if (!ctx.hasChanges) {
    emit({});
    return;
  }

  const template = fs.readFileSync(path.join(PLUGIN_ROOT, "prompts", "stop-review-gate.md"), "utf8").trim();
  const sections = [
    template,
    input.lastUserInput ? `## User request\n${input.lastUserInput}` : "",
    ctx.stat ? `## Changed files\n\`\`\`\n${ctx.stat}\n\`\`\`` : "",
    ctx.diff ? `## Diff\n\`\`\`diff\n${ctx.diff}\n\`\`\`` : "",
  ].filter(Boolean);

  try {
    const res = await runClaude({
      prompt: sections.join("\n\n"),
      cwd: ctx.root,
      permissionMode: "plan",
      disallowedTools: ["Edit", "Write", "NotebookEdit"],
    });

    if (!res.ok) {
      // Fail-open on CLI/auth error so the agent is never trapped in an unbreakable stop loop.
      process.stderr.write(`claude-review-gate skipped: ${res.error}\n`);
      emit({});
      return;
    }

    const parsed = parseGateResponse(res.result);
    if (parsed.block) {
      emit({ decision: "continue", reason: parsed.reason });
      return;
    }
    emit({});
  } catch (err) {
    process.stderr.write(`claude-review-gate error: ${err.message}\n`);
    emit({});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`claude-review-gate fatal: ${err.message}\n`);
    emit({});
  });
}
