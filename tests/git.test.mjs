import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { collectReviewContext } from "../scripts/lib/git.mjs";

function git(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
}

test("collectReviewContext captures working tree diff and rejects invalid base ref", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-git-"));
  try {
    git(dir, "init");
    git(dir, "config", "user.email", "test@example.com");
    git(dir, "config", "user.name", "Test");
    fs.writeFileSync(path.join(dir, "a.txt"), "hello\n", "utf8");
    git(dir, "add", "a.txt");
    git(dir, "commit", "-m", "init");

    const clean = collectReviewContext(dir);
    assert.equal(clean.hasChanges, false);

    fs.writeFileSync(path.join(dir, "a.txt"), "hello world\n", "utf8");
    const dirty = collectReviewContext(dir);
    assert.equal(dirty.hasChanges, true);
    assert.match(dirty.diff, /\+hello world/);

    assert.throws(() => collectReviewContext(dir, { base: "nonexistent-ref" }), /Invalid git base ref/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
