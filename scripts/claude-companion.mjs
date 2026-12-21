#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./lib/args.mjs";
import {
  REVIEW_ISOLATION_OPTS,
  checkClaudeSetup,
  getClaudeVersion,
  runClaude,
  supportsPermissionPromptsFlag,
  validatePermissionMode,
} from "./lib/claude.mjs";
import { collectReviewContext } from "./lib/git.mjs";
import {
  cancelJob,
  consumeJobHandoff,
  createJobId,
  deleteJobHandoff,
  deleteJobPid,
  findLatestJob,
  listJobs,
  loadConfig,
  loadJob,
  saveConfig,
  saveJob,
  spawnBackgroundWorker,
  writeJobHandoff,
  writeJobPid,
} from "./lib/jobs.mjs";
import { renderJobResult, renderSetup, renderStatusList } from "./lib/render.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, "..");

function readPluginFile(relPath) {
  return fs.readFileSync(path.join(PLUGIN_ROOT, relPath), "utf8");
}

function buildReviewPrompt(kind, ctx, focusText) {
  const template =
    kind === "adversarial-review"
      ? readPluginFile("prompts/adversarial-review.md")
      : readPluginFile("prompts/review.md");

  const sections = [
    template.trim(),
    "",
    `## Target: ${ctx.targetLabel}`,
    ctx.stat ? `### Changed files\n\`\`\`\n${ctx.stat}\n\`\`\`` : "",
    ctx.untracked.length > 0 ? `### Untracked files\n${ctx.untracked.map((f) => `- ${f}`).join("\n")}` : "",
    ctx.diff ? `### Diff\n\`\`\`diff\n${ctx.diff}\n\`\`\`` : "",
    focusText ? `## Specific focus requested by user\n${focusText}` : "",
  ].filter(Boolean);

  return sections.join("\n\n");
}

async function executeJob(cwd, job, runtimeInput = {}) {
  job.status = "running";
  job.pid = process.pid;
  job.startedAt = new Date().toISOString();
  saveJob(cwd, job);

  const started = Date.now();
  const isRescue = job.kind === "rescue";
  const onProgress = isRescue
    ? (update) => {
        const latest = loadJob(cwd, job.id);
        if (!latest || latest.status === "cancelled") {
          return;
        }
        if (update.progress) latest.progress = update.progress;
        if (update.partialOutput) latest.partialOutput = update.partialOutput;
        if (update.model) latest.model = update.model;
        if (typeof update.costUsd === "number") latest.costUsd = update.costUsd;
        if (update.sessionId) latest.sessionId = update.sessionId;
        latest.updatedAt = new Date().toISOString();
        saveJob(cwd, latest);
      }
    : undefined;

  try {
    const claudeVersion = isRescue ? getClaudeVersion(job.cwd) : null;
    const permissionPromptsNone = isRescue && supportsPermissionPromptsFlag(claudeVersion);
    const res = await runClaude({
      prompt: runtimeInput.prompt,
      cwd: job.cwd,
      outputFormat: isRescue ? "stream-json" : "json",
      model: job.model,
      effort: job.effort,
      permissionMode: job.permissionMode,
      disallowedTools: job.disallowedTools,
      allowedTools: job.allowedTools,
      jsonSchema: runtimeInput.jsonSchema,
      resume: job.resume,
      sessionId: isRescue && !job.resume ? job.sessionId || undefined : undefined,
      sessionName: isRescue ? job.sessionName || `agy:${job.id}` : undefined,
      worktree: job.worktree,
      forkSession: job.forkSession,
      permissionPromptsNone,
      maxBudgetUsd: job.maxBudgetUsd,
      maxTurns: job.maxTurns,
      onProgress,
      strictMcpConfig: job.strictMcpConfig,
      disableSlashCommands: job.disableSlashCommands,
      excludeDynamicSystemPromptSections: job.excludeDynamicSystemPromptSections,
    });

    // Re-read in case job was cancelled while running
    const latest = loadJob(cwd, job.id);
    if (latest?.status === "cancelled") {
      return latest;
    }

    job.status = res.ok ? "completed" : "failed";
    job.result = res.result;
    job.structuredOutput = res.structuredOutput;
    job.sessionId = res.sessionId || job.sessionId || job.resume || null;
    if (res.partialOutput || latest?.partialOutput) {
      job.partialOutput = res.partialOutput || latest.partialOutput;
    }
    if (res.progress || latest?.progress) {
      job.progress = res.progress || latest.progress;
    }
    if (res.model || latest?.model) {
      job.model = res.model || latest.model;
    }
    job.error = res.error;
    job.errors = res.errors ?? [];
    job.subtype = res.subtype ?? null;
    job.terminalReason = res.terminalReason ?? null;
    job.permissionDenials = res.permissionDenials ?? [];
    job.numTurns = res.numTurns ?? null;
    job.costUsd = typeof res.costUsd === "number" ? res.costUsd : latest?.costUsd ?? null;
    job.durationMs = res.durationMs ?? Date.now() - started;
    job.finishedAt = new Date().toISOString();
    saveJob(cwd, job);
    return job;
  } catch (err) {
    const latest = loadJob(cwd, job.id);
    if (latest?.status === "cancelled") {
      return latest;
    }
    job.status = "failed";
    job.error = err.message;
    job.durationMs = Date.now() - started;
    job.finishedAt = new Date().toISOString();
    saveJob(cwd, job);
    return job;
  } finally {
    deleteJobPid(cwd, job.id);
  }
}

async function startOrRunJob(cwd, job, background, asJson, runtimeInput) {
  saveJob(cwd, job);
  if (background) {
    writeJobHandoff(cwd, job.id, runtimeInput);
    let pid;
    try {
      pid = spawnBackgroundWorker(__filename, cwd, job.id);
    } catch (err) {
      deleteJobHandoff(cwd, job.id);
      throw err;
    }
    if (pid) {
      writeJobPid(cwd, job.id, pid);
    }
    const current = loadJob(cwd, job.id);
    const reportedStatus = !current || current.status === "queued" ? "running" : current.status;
    if (asJson) {
      console.log(JSON.stringify({ id: job.id, status: reportedStatus, pid }, null, 2));
    } else {
      console.log(`Started background job ${job.id} (${job.kind}).`);
      console.log(`Check progress: /claude status`);
      console.log(`Fetch result:   /claude result ${job.id}`);
      console.log(`Cancel job:     /claude cancel ${job.id}`);
    }
    return 0;
  }

  const finished = await executeJob(cwd, job, runtimeInput);
  if (asJson) {
    console.log(JSON.stringify(finished, null, 2));
  } else {
    console.log(renderJobResult(finished));
  }
  return finished.status === "completed" ? 0 : 1;
}

function printHelp() {
  console.log(`claude-companion — Invoke Claude Code from Antigravity

Usage:
  node scripts/claude-companion.mjs <command> [options]

Commands:
  setup [--enable-review-gate | --disable-review-gate] [--gate-model <model>] [--gate-max-budget-usd <amount>]
                                       Check claude CLI/auth and configure Stop Review Gate
  review [--base <ref>] [--background] Read-only code review of current changes
  adversarial-review [--base <ref>] [--background] [focus...]
                                       Steerable challenge review of design & risks
  rescue [--resume [id]] [--fresh] [--readonly] [--background] <task...>
                                       Delegate investigation or fix to Claude Code
  status                               List active and recent Claude jobs
  result [job-id]                      Show output and resume command for a job
  cancel [job-id]                      Cancel a running background job

Common options:
  --model <model>                      Model alias or full name (e.g. sonnet, opus)
  --effort <level>                     low | medium | high | xhigh | max
  --permission-mode <mode>             plan | acceptEdits | auto | dontAsk | manual
  --max-budget-usd <amount>            Cap spend for this job
  --max-turns <n>                      Cap agentic turns (rescue)
  --allowedTools <tools>               Comma-separated tool allowlist (rescue)
  --worktree                           Run rescue in an isolated git worktree
  --fork-session                       Fork session when resuming (rescue)
  --background | --wait                Run detached in background or wait (default)
  --cwd <path>                         Working directory (default: current directory)
  --json                               Emit raw JSON output`);
}

async function main() {
  const { command, flags, positional } = parseArgs(process.argv.slice(2));
  const cwd = path.resolve(flags.cwd || process.cwd());

  if (command === "help" || flags.help) {
    printHelp();
    return 0;
  }

  if (command === "__worker") {
    const jobId = positional[0];
    if (!jobId) throw new Error("Missing job ID for worker");
    const job = loadJob(cwd, jobId);
    if (!job) {
      deleteJobHandoff(cwd, jobId);
      deleteJobPid(cwd, jobId);
      throw new Error(`Job not found: ${jobId}`);
    }
    if (job.status === "cancelled") {
      deleteJobHandoff(cwd, jobId);
      deleteJobPid(cwd, jobId);
      return 0;
    }
    let handoff;
    try {
      handoff = consumeJobHandoff(cwd, jobId);
    } catch (err) {
      deleteJobPid(cwd, jobId);
      const latest = loadJob(cwd, jobId);
      if (latest?.status === "cancelled") return 0;
      job.status = "failed";
      job.error = `Missing job handoff data: ${err.message}`;
      job.finishedAt = new Date().toISOString();
      saveJob(cwd, job);
      return 1;
    }
    await executeJob(cwd, job, handoff);
    return 0;
  }

  if (command === "setup") {
    if (flags.permissionMode !== undefined) {
      throw new Error(`--permission-mode "${flags.permissionMode}" is not supported for setup`);
    }
    if (flags.enableReviewGate && flags.disableReviewGate) {
      throw new Error("Cannot pass both --enable-review-gate and --disable-review-gate");
    }
    const patch = {};
    if (flags.enableReviewGate) {
      patch.stopReviewGate = true;
    } else if (flags.disableReviewGate) {
      patch.stopReviewGate = false;
    }
    if (flags.gateModel !== undefined) {
      patch.gateModel = flags.gateModel;
    }
    if (flags.gateMaxBudgetUsd !== undefined) {
      patch.gateMaxBudgetUsd = Number(flags.gateMaxBudgetUsd);
    }
    if (Object.keys(patch).length > 0) {
      saveConfig(cwd, patch);
    }
    const config = loadConfig(cwd);
    const info = {
      ...checkClaudeSetup(cwd),
      stopReviewGate: config.stopReviewGate,
      gateModel: config.gateModel ?? null,
      gateMaxBudgetUsd: config.gateMaxBudgetUsd ?? 0.25,
    };
    if (flags.json) {
      console.log(JSON.stringify(info, null, 2));
    } else {
      console.log(renderSetup(info));
    }
    return info.installed && info.authenticated ? 0 : 1;
  }

  if (command === "status") {
    const jobs = listJobs(cwd);
    if (flags.json) {
      console.log(JSON.stringify(jobs, null, 2));
    } else {
      console.log(renderStatusList(jobs));
    }
    return 0;
  }

  if (command === "result") {
    const jobId = positional[0];
    const terminalJobs = listJobs(cwd).filter(
      (j) => j.status === "completed" || j.status === "failed" || j.status === "cancelled",
    );
    terminalJobs.sort((a, b) =>
      (b.finishedAt || b.createdAt || "").localeCompare(a.finishedAt || a.createdAt || ""),
    );
    const job = jobId ? loadJob(cwd, jobId) : terminalJobs[0] || findLatestJob(cwd);
    if (!job) {
      console.error(jobId ? `Job not found: ${jobId}` : "No Claude jobs found for this workspace.");
      return 1;
    }
    if (flags.json) {
      console.log(JSON.stringify(job, null, 2));
    } else {
      console.log(renderJobResult(job));
    }
    return job.status === "failed" ? 1 : 0;
  }

  if (command === "cancel") {
    const res = cancelJob(cwd, positional[0]);
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.ok) {
      console.log(`Cancelled job ${res.job.id}.`);
    } else {
      console.error(res.message);
    }
    return res.ok ? 0 : 1;
  }

  if (command === "review" || command === "adversarial-review") {
    if (flags.permissionMode !== undefined) {
      throw new Error(`--permission-mode "${flags.permissionMode}" is not supported for ${command}`);
    }
    if (flags.maxTurns !== undefined) {
      throw new Error("--max-turns is only supported for rescue");
    }
    if (command === "review" && positional.length > 0) {
      throw new Error(
        "Standard `review` does not take custom focus text. Use `adversarial-review` to steer focus.",
      );
    }
    const ctx = collectReviewContext(cwd, { base: flags.base });
    if (!ctx.hasChanges) {
      console.log(`No changes to review (${ctx.targetLabel}).`);
      return 0;
    }

    const focusText = positional.join(" ").trim();
    const schema = JSON.parse(readPluginFile("schemas/review-output.schema.json"));
    const job = {
      id: createJobId(command === "review" ? "rev" : "adv"),
      kind: command,
      status: "queued",
      cwd: ctx.root,
      target: ctx.targetLabel,
      model: flags.model || null,
      effort: flags.effort || null,
      ...REVIEW_ISOLATION_OPTS,
      maxBudgetUsd: flags.maxBudgetUsd || null,
      createdAt: new Date().toISOString(),
    };

    return startOrRunJob(cwd, job, Boolean(flags.background && !flags.wait), Boolean(flags.json), {
      prompt: buildReviewPrompt(command, ctx, focusText),
      jsonSchema: schema,
    });
  }

  if (command === "rescue") {
    const task = positional.join(" ").trim();
    if (!task) {
      throw new Error("Missing task description. Usage: rescue [options] <task>");
    }

    if (flags.forkSession && (!flags.resume || flags.fresh)) {
      throw new Error("--fork-session requires --resume (and cannot be combined with --fresh).");
    }

    let resumeId = null;
    if (flags.resume && !flags.fresh) {
      if (typeof flags.resume === "string") {
        resumeId = flags.resume;
      } else {
        const prev = findLatestJob(cwd, (j) => j.kind === "rescue" && j.sessionId);
        if (!prev) {
          throw new Error("No previous rescue session found to resume. Omit --resume or pass --fresh.");
        }
        resumeId = prev.sessionId;
      }
    }

    if (flags.readonly && flags.permissionMode !== undefined) {
      throw new Error(`--permission-mode "${flags.permissionMode}" cannot be combined with --readonly`);
    }
    const permissionMode = flags.readonly ? "plan" : flags.permissionMode || "acceptEdits";
    validatePermissionMode(permissionMode);
    const disallowedTools = flags.readonly ? ["Edit", "Write", "NotebookEdit"] : [];
    const targetLabel = resumeId
      ? `resume ${resumeId.slice(0, 8)}${flags.forkSession ? " (fork)" : ""}`
      : "rescue task";

    const jobId = createJobId("rsc");
    const job = {
      id: jobId,
      kind: "rescue",
      status: "queued",
      cwd,
      target: targetLabel,
      model: flags.model || null,
      effort: flags.effort || null,
      permissionMode,
      disallowedTools,
      allowedTools: flags.allowedTools || null,
      resume: resumeId,
      sessionId: resumeId || crypto.randomUUID(),
      sessionName: `agy:${jobId}`,
      worktree: Boolean(flags.worktree),
      forkSession: Boolean(flags.forkSession),
      maxBudgetUsd: flags.maxBudgetUsd || null,
      maxTurns: flags.maxTurns || null,
      createdAt: new Date().toISOString(),
    };

    return startOrRunJob(cwd, job, Boolean(flags.background && !flags.wait), Boolean(flags.json), {
      prompt: task,
    });
  }

  throw new Error(`Unknown command: ${command}. Run with --help for usage.`);
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  });
