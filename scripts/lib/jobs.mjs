import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { getGitRoot } from "./git.mjs";

function getStateBaseDir() {
  if (process.platform === "win32") {
    return path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
      "cc-plugin-antigravity",
    );
  }
  return path.join(
    process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"),
    "cc-plugin-antigravity",
  );
}

function getWorkspaceKey(cwd) {
  const base = getGitRoot(cwd) || path.resolve(cwd);
  let canonical = path.resolve(base);
  try {
    canonical = fs.realpathSync(canonical);
  } catch {
  }
  const normalized = process.platform === "win32" ? canonical.toLowerCase() : canonical;
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 12);
}

export function getStateDir(cwd) {
  if (process.env.CLAUDE_PLUGIN_STATE_DIR) {
    fs.mkdirSync(process.env.CLAUDE_PLUGIN_STATE_DIR, { recursive: true });
    return process.env.CLAUDE_PLUGIN_STATE_DIR;
  }
  const dir = path.join(getStateBaseDir(), getWorkspaceKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const DEFAULT_CONFIG = {
  stopReviewGate: false,
  gateModel: null,
  gateMaxBudgetUsd: 0.25,
};

export function loadConfig(cwd) {
  const file = path.join(getStateDir(cwd), "config.json");
  if (!fs.existsSync(file)) {
    return { ...DEFAULT_CONFIG };
  }
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function writeFileAtomic(file, content, options = "utf8") {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, options);
  fs.renameSync(tmp, file);
}

export function saveConfig(cwd, patch) {
  const next = { ...loadConfig(cwd), ...patch };
  const file = path.join(getStateDir(cwd), "config.json");
  writeFileAtomic(file, JSON.stringify(next, null, 2), "utf8");
  return next;
}

function assertValidJobId(jobId) {
  if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error(`Invalid job ID: ${jobId}`);
  }
}

export function jobFilePath(cwd, jobId) {
  assertValidJobId(jobId);
  return path.join(getStateDir(cwd), `${jobId}.json`);
}

export function handoffFilePath(cwd, jobId) {
  assertValidJobId(jobId);
  return path.join(getStateDir(cwd), `${jobId}.handoff.json`);
}

export function writeJobHandoff(cwd, jobId, payload) {
  const file = handoffFilePath(cwd, jobId);
  writeFileAtomic(file, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
  return file;
}

export function pidFilePath(cwd, jobId) {
  assertValidJobId(jobId);
  return path.join(getStateDir(cwd), `${jobId}.pid`);
}

export function writeJobPid(cwd, jobId, pid) {
  const file = pidFilePath(cwd, jobId);
  writeFileAtomic(file, String(pid), "utf8");
  return file;
}

export function readJobPid(cwd, jobId) {
  const file = pidFilePath(cwd, jobId);
  if (!fs.existsSync(file)) return null;
  try {
    const pid = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function deleteJobPid(cwd, jobId) {
  fs.rmSync(pidFilePath(cwd, jobId), { force: true });
}

export function consumeJobHandoff(cwd, jobId) {
  const file = handoffFilePath(cwd, jobId);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } finally {
    fs.rmSync(file, { force: true });
  }
}

export function deleteJobHandoff(cwd, jobId) {
  fs.rmSync(handoffFilePath(cwd, jobId), { force: true });
}

export function createJobId(kind) {
  const short = crypto.randomBytes(3).toString("hex");
  return `${kind}-${short}`;
}

const MAX_RETAINED_JOBS = 50;

function isJobJsonFile(fileName) {
  return (
    fileName.endsWith(".json") &&
    fileName !== "config.json" &&
    !fileName.endsWith(".handoff.json") &&
    !fileName.endsWith(".tmp")
  );
}

function pruneJobs(dir) {
  const files = fs.readdirSync(dir).filter(isJobJsonFile);
  if (files.length <= MAX_RETAINED_JOBS) return;

  const entries = [];
  for (const name of files) {
    const filePath = path.join(dir, name);
    try {
      const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
      entries.push({
        filePath,
        createdAt: data.createdAt || "",
        status: data.status || "",
        id: data.id || name.slice(0, -5),
      });
    } catch {
      entries.push({ filePath, createdAt: "", status: "", id: name.slice(0, -5) });
    }
  }

  entries.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  let kept = entries.filter((e) => e.status === "running" || e.status === "queued").length;
  for (const entry of entries) {
    if (entry.status === "running" || entry.status === "queued") continue;
    if (kept < MAX_RETAINED_JOBS) {
      kept += 1;
      continue;
    }
    fs.rmSync(entry.filePath, { force: true });
    fs.rmSync(path.join(dir, `${entry.id}.handoff.json`), { force: true });
    fs.rmSync(path.join(dir, `${entry.id}.pid`), { force: true });
  }
}

export function saveJob(cwd, job) {
  const file = jobFilePath(cwd, job.id);
  writeFileAtomic(file, JSON.stringify(job, null, 2), "utf8");
  pruneJobs(path.dirname(file));
  return job;
}

export function loadJob(cwd, jobId) {
  const file = jobFilePath(cwd, jobId);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function isPidAlive(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

export function listJobs(cwd) {
  const dir = getStateDir(cwd);
  const files = fs.readdirSync(dir).filter(isJobJsonFile);
  const jobs = [];

  for (const file of files) {
    try {
      const job = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
      if (job.status === "running" || job.status === "queued") {
        const pid = job.pid || readJobPid(cwd, job.id);
        if (pid && !isPidAlive(pid)) {
          job.status = "failed";
          job.error = job.error || "Background worker exited unexpectedly";
          job.finishedAt = job.finishedAt || new Date().toISOString();
          deleteJobPid(cwd, job.id);
          deleteJobHandoff(cwd, job.id);
          saveJob(cwd, job);
        }
      }
      jobs.push(job);
    } catch {
      // ignore corrupted state file
    }
  }

  return jobs.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
}

export function findLatestJob(cwd, predicate = () => true) {
  return listJobs(cwd).find(predicate) || null;
}

export function spawnBackgroundWorker(companionScriptPath, cwd, jobId) {
  const child = spawn(process.execPath, [companionScriptPath, "__worker", jobId, "--cwd", cwd], {
    cwd,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  return child.pid;
}

export function cancelJob(cwd, jobId) {
  const job = jobId ? loadJob(cwd, jobId) : findLatestJob(cwd, (j) => j.status === "running" || j.status === "queued");
  if (!job) {
    return { ok: false, message: jobId ? `Job not found: ${jobId}` : "No running Claude jobs found." };
  }
  if (job.status !== "running" && job.status !== "queued") {
    return { ok: false, message: `Job ${job.id} is already ${job.status}.` };
  }

  const pid = job.pid || readJobPid(cwd, job.id);
  if (pid && isPidAlive(pid)) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
    } else {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // already exited
        }
      }
    }
  }

  const latest = loadJob(cwd, job.id) || job;
  latest.status = "cancelled";
  latest.finishedAt = new Date().toISOString();
  deleteJobHandoff(cwd, latest.id);
  deleteJobPid(cwd, latest.id);
  saveJob(cwd, latest);
  return { ok: true, job: latest };
}
