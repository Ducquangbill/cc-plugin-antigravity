import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

export function getStateDir(cwd) {
  if (process.env.CLAUDE_PLUGIN_STATE_DIR) {
    fs.mkdirSync(process.env.CLAUDE_PLUGIN_STATE_DIR, { recursive: true });
    return process.env.CLAUDE_PLUGIN_STATE_DIR;
  }
  const normalized = path.resolve(cwd).toLowerCase();
  const hash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  const dir = path.join(os.tmpdir(), "cc-plugin-antigravity", hash);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function loadConfig(cwd) {
  const file = path.join(getStateDir(cwd), "config.json");
  if (!fs.existsSync(file)) {
    return { stopReviewGate: false };
  }
  try {
    return { stopReviewGate: false, ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {
    return { stopReviewGate: false };
  }
}

export function saveConfig(cwd, patch) {
  const next = { ...loadConfig(cwd), ...patch };
  const file = path.join(getStateDir(cwd), "config.json");
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return next;
}

export function jobFilePath(cwd, jobId) {
  if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) {
    throw new Error(`Invalid job ID: ${jobId}`);
  }
  return path.join(getStateDir(cwd), `${jobId}.json`);
}

export function createJobId(kind) {
  const short = crypto.randomBytes(3).toString("hex");
  return `${kind}-${short}`;
}

export function saveJob(cwd, job) {
  const file = jobFilePath(cwd, job.id);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(job, null, 2), "utf8");
  fs.renameSync(tmp, file);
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
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "config.json");
  const jobs = [];

  for (const file of files) {
    try {
      const job = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
      if (job.status === "running" && job.pid && !isPidAlive(job.pid)) {
        job.status = "failed";
        job.error = job.error || "Background worker exited unexpectedly";
        job.finishedAt = job.finishedAt || new Date().toISOString();
        saveJob(cwd, job);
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
  const job = jobId ? loadJob(cwd, jobId) : findLatestJob(cwd, (j) => j.status === "running");
  if (!job) {
    return { ok: false, message: jobId ? `Job not found: ${jobId}` : "No running Claude jobs found." };
  }
  if (job.status !== "running") {
    return { ok: false, message: `Job ${job.id} is already ${job.status}.` };
  }

  if (job.pid && isPidAlive(job.pid)) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(job.pid), "/T", "/F"], { windowsHide: true });
    } else {
      try {
        process.kill(-job.pid, "SIGTERM");
      } catch {
        try {
          process.kill(job.pid, "SIGTERM");
        } catch {
          // already exited
        }
      }
    }
  }

  job.status = "cancelled";
  job.finishedAt = new Date().toISOString();
  saveJob(cwd, job);
  return { ok: true, job };
}
