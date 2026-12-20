#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runClaude } from "./lib/claude.mjs";
import { collectReviewContext } from "./lib/git.mjs";
import { loadConfig, saveConfig } from "./lib/jobs.mjs";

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

function computeDiffHash(ctx) {
  const payload = `${ctx.stat}\n---\n${ctx.diff}\n---\n${ctx.untracked.join("\n")}`;
  return crypto.createHash("sha256").update(payload).digest("hex");
}

export function parseGateResponse(structuredOutput) {
  if (!structuredOutput || typeof structuredOutput !== "object") {
    return { valid: false, block: false, reason: null };
  }
  const { decision, reason } = structuredOutput;
  if (decision !== "allow" && decision !== "block") {
    return { valid: false, block: false, reason: null };
  }
  if (decision === "block") {
    const detail = String(reason || "").trim() || "Review issues found.";
    return {
      valid: true,
      block: true,
      reason: `Claude review gate blocked stop — fix these issues first: ${detail}`,
    };
  }
  return { valid: true, block: false, reason: null };
}

async function main() {
  const input = readStdinJson();
  const cwd = input.cwd || (Array.isArray(input.workspacePaths) && input.workspacePaths[0]) || process.cwd();

  const config = loadConfig(cwd);
  if (!config.stopReviewGate) {
    emit({});
    return;
  }

  if (input.fullyIdle === false) {
    emit({});
    return;
  }
  if (input.continuationActive === true) {
    emit({});
    return;
  }
  if (Boolean(input.rootConversationId) && input.rootConversationId !== input.conversationId) {
    emit({});
    return;
  }
  if (input.terminationReason !== "NO_TOOL_CALL") {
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

  const diffHash = computeDiffHash(ctx);
  if (diffHash === config.lastReviewedDiffHash) {
    emit({});
    return;
  }

  const template = fs.readFileSync(path.join(PLUGIN_ROOT, "prompts", "stop-review-gate.md"), "utf8").trim();
  const stopGateSchema = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, "schemas", "stop-review-gate.schema.json"), "utf8"),
  );
  const sections = [
    template,
    input.lastUserInput ? `## User request\n${input.lastUserInput}` : "",
    ctx.stat ? `## Changed files\n\`\`\`\n${ctx.stat}\n\`\`\`` : "",
    ctx.untracked.length > 0 ? `## Untracked files\n${ctx.untracked.map((f) => `- ${f}`).join("\n")}` : "",
    ctx.diff ? `## Diff\n\`\`\`diff\n${ctx.diff}\n\`\`\`` : "",
  ].filter(Boolean);

  try {
    const res = await runClaude({
      prompt: sections.join("\n\n"),
      cwd: ctx.root,
      permissionMode: "plan",
      disallowedTools: ["Bash", "Edit", "Write", "NotebookEdit"],
      strictMcpConfig: true,
      disableSlashCommands: true,
      excludeDynamicSystemPromptSections: true,
      noSessionPersistence: true,
      maxTurns: 4,
      maxBudgetUsd: config.gateMaxBudgetUsd ?? 0.25,
      model: config.gateModel || null,
      jsonSchema: stopGateSchema,
      timeoutMs: Number(process.env.CLAUDE_GATE_TIMEOUT_MS) || 120_000,
    });

    if (!res.ok) {
      process.stderr.write(`claude-review-gate skipped: ${res.error}\n`);
      emit({});
      return;
    }

    const parsed = parseGateResponse(res.structuredOutput);
    if (!parsed.valid) {
      process.stderr.write("claude-review-gate skipped: invalid structured output\n");
      emit({});
      return;
    }

    saveConfig(cwd, { lastReviewedDiffHash: diffHash });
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
