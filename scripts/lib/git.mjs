import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAX_DIFF_CHARS = 120_000;

function runGit(args, cwd) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    ok: res.status === 0,
    stdout: (res.stdout || "").trimEnd(),
    stderr: (res.stderr || "").trim(),
  };
}

export function getGitRoot(cwd) {
  const res = runGit(["rev-parse", "--show-toplevel"], cwd);
  return res.ok ? res.stdout.trim() : null;
}

/**
 * Collect review target context: either diff against --base <ref> or uncommitted working tree changes.
 */
export function collectReviewContext(cwd, { base, includeDiffHash = false } = {}) {
  const root = getGitRoot(cwd);
  if (!root) {
    throw new Error(`Not a git repository: ${cwd}`);
  }

  const branchRes = runGit(["rev-parse", "--abbrev-ref", "HEAD"], root);
  const branch = branchRes.ok ? branchRes.stdout.trim() : "HEAD";

  let targetLabel;
  let stat = "";
  let diff = "";
  let untracked = [];

  if (base) {
    // Validate ref exists and prevent option injection via --
    const verify = runGit(["rev-parse", "--verify", "--end-of-options", base], root);
    if (!verify.ok) {
      throw new Error(`Invalid git base ref "${base}": ${verify.stderr}`);
    }
    const range = `${base}...HEAD`;
    targetLabel = `branch ${branch} vs ${base}`;
    stat = runGit(["diff", "--stat", range], root).stdout;
    diff = runGit(["diff", range], root).stdout;
  } else {
    targetLabel = `working tree on ${branch}`;
    const hasHead = runGit(["rev-parse", "--verify", "HEAD"], root).ok;
    const statusRes = runGit(["status", "--short"], root);
    stat = statusRes.stdout;

    if (hasHead) {
      diff = runGit(["diff", "HEAD"], root).stdout;
    } else {
      const staged = runGit(["diff", "--cached"], root).stdout;
      const unstaged = runGit(["diff"], root).stdout;
      diff = [staged, unstaged].filter(Boolean).join("\n");
    }

    const untrackedRes = runGit(["ls-files", "--others", "--exclude-standard"], root);
    if (untrackedRes.ok && untrackedRes.stdout) {
      untracked = untrackedRes.stdout.split(/\r?\n/).filter(Boolean);
    }
  }

  let diffHash = null;
  if (includeDiffHash) {
    const hash = crypto.createHash("sha256");
    hash.update(stat);
    hash.update("\0");
    hash.update(diff);
    for (const relPath of untracked) {
      hash.update("\0");
      hash.update(relPath);
      hash.update("\0");
      const fullPath = path.join(root, relPath);
      try {
        const st = fs.lstatSync(fullPath);
        if (st.isFile()) {
          hash.update(fs.readFileSync(fullPath));
        } else if (st.isSymbolicLink()) {
          hash.update(`symlink:${fs.readlinkSync(fullPath)}`);
        } else {
          hash.update("non-file");
        }
      } catch {
        hash.update("unreadable");
      }
    }
    diffHash = hash.digest("hex");
  }

  let truncated = false;
  if (diff.length > MAX_DIFF_CHARS) {
    // shortcut: hard character cap on inline diff; Claude still has Read/Grep for full files
    diff = `${diff.slice(0, MAX_DIFF_CHARS)}\n\n... [diff truncated at ${MAX_DIFF_CHARS} chars; use Read tool to inspect remaining files]`;
    truncated = true;
  }

  const hasChanges = Boolean(diff.trim() || stat.trim() || untracked.length > 0);

  return {
    root,
    branch,
    targetLabel,
    stat,
    diff,
    untracked,
    truncated,
    hasChanges,
    diffHash,
  };
}
