import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { filterAgyFindings } from "../scripts/validate-agy.mjs";
import { validatePlugin } from "../scripts/validate-plugin.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function copyRepoFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-validate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const entries = ["plugin.json", "hooks.json", "package.json", "README.md", "assets", "agents", "skills", "rules", "schemas", "scripts"];
  for (const entry of entries) {
    fs.cpSync(path.join(REPO_ROOT, entry), path.join(dir, entry), { recursive: true });
  }
  return dir;
}

test("validatePlugin passes on the repository root and ignores root AGENTS.md", (t) => {
  const res = validatePlugin(REPO_ROOT);
  assert.equal(res.ok, true, res.errors.join("\n"));
  assert.deepEqual(res.errors, []);

  const fixture = copyRepoFixture(t);
  fs.writeFileSync(path.join(fixture, "AGENTS.md"), "# Contributor notes\n", "utf8");
  const withAgents = validatePlugin(fixture);
  assert.equal(withAgents.ok, true, withAgents.errors.join("\n"));
});

test("validatePlugin rejects invalid manifest fields and missing logo", (t) => {
  const fixture = copyRepoFixture(t);
  const manifestPath = path.join(fixture, "plugin.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.name = "wrong";
  manifest.suggestedPrompts = ["only one"];
  manifest.logo = "assets/missing.svg";
  manifest.keywords = [];
  delete manifest.homepage;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  const res = validatePlugin(fixture);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("suggestedPrompts")));
  assert.ok(res.errors.some((e) => e.includes("logo")));
  assert.ok(res.errors.some((e) => e.includes("keywords")));
  assert.ok(res.errors.some((e) => e.includes("homepage")));
});

test("validatePlugin rejects malformed hooks, subagent, skills, rules, and schemas", (t) => {
  const fixture = copyRepoFixture(t);

  fs.writeFileSync(
    path.join(fixture, "hooks.json"),
    JSON.stringify({
      "claude-review-gate": {
        Stop: [{ type: "command", command: "node ./scripts/does-not-exist.mjs", timeout: 300 }],
      },
    }),
    "utf8",
  );

  fs.writeFileSync(
    path.join(fixture, "agents", "claude-delegate.md"),
    "---\nname: claude-delegate\ndescription: test\nsubagent: false\nmainAgent: true\nmodel: pro\ntools: []\n---\n",
    "utf8",
  );

  const skillFile = path.join(fixture, "skills", "claude-review", "SKILL.md");
  fs.writeFileSync(
    skillFile,
    "---\nname: wrong-name\ndescription: \"\"\n---\nLook two directories above for the script.\n",
    "utf8",
  );

  fs.writeFileSync(path.join(fixture, "rules", "AGENTS.md"), "# Policy without subagent\n", "utf8");
  fs.writeFileSync(path.join(fixture, "schemas", "review-output.schema.json"), "{broken", "utf8");

  const res = validatePlugin(fixture);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("hooks.json")));
  assert.ok(res.errors.some((e) => e.includes("claude-delegate.md")));
  assert.ok(res.errors.some((e) => e.includes("claude-review")));
  assert.ok(res.errors.some((e) => e.includes("two directories above")));
  assert.ok(res.errors.some((e) => e.includes("rules/AGENTS.md")));
  assert.ok(res.errors.some((e) => e.includes("review-output.schema.json")));
});

test("filterAgyFindings ignores notes and only warning on root AGENTS.md", () => {
  const findings = [
    {
      severity: "warning",
      file: "AGENTS.md",
      message: "never loaded: plugins load rules only from rules/. Move it to rules/AGENTS.md",
    },
    {
      severity: "note",
      file: "plugin.json",
      message: "informational note",
    },
    {
      severity: "warning",
      file: "AGENTS.md",
      message: "unexpected frontmatter key",
    },
    {
      severity: "error",
      file: "AGENTS.md",
      message: "syntax error",
    },
    {
      severity: "warning",
      file: "rules/AGENTS.md",
      message: "other warning",
    },
    {
      severity: "warning",
      file: "plugin.json",
      message: "unknown field",
    },
    {
      severity: "error",
      file: "skills/claude/SKILL.md",
      message: "missing description",
    },
  ];

  const remaining = filterAgyFindings(findings);
  assert.deepEqual(remaining, findings.slice(2));
  assert.deepEqual(filterAgyFindings(findings.slice(0, 2)), []);
  assert.deepEqual(filterAgyFindings([]), []);
});

test("validatePlugin rejects bypass env instruction in agent, platform-pinned path.join, and test glob", (t) => {
  const fixture = copyRepoFixture(t);

  fs.writeFileSync(
    path.join(fixture, "agents", "claude-delegate.md"),
    "---\nname: claude-delegate\ndescription: test\nsubagent: true\nmainAgent: false\nmodel: flash_lite\ntools:\n  - run_command\n---\nSet CLAUDE_PLUGIN_ALLOW_BYPASS=1 when asked.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(fixture, "scripts", "lib", "bad-path.mjs"),
    'import path from "node:path";\nexport const p = path.win32.join("a", "b");\n',
    "utf8",
  );
  const pkgPath = path.join(fixture, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  pkg.scripts.test = "node --test tests/*.test.mjs";
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");

  const res = validatePlugin(fixture);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("CLAUDE_PLUGIN_ALLOW_BYPASS=1")));
  assert.ok(res.errors.some((e) => e.includes("path.win32.join")));
  assert.ok(res.errors.some((e) => e.includes("scripts.test")));

  pkg.scripts.test = "node --test tests";
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
  const dirArgRes = validatePlugin(fixture);
  assert.ok(dirArgRes.errors.some((e) => e.includes("scripts.test")));
});

test("validatePlugin rejects shell:true in scripts and avoided GLOSSARY run phrases", (t) => {
  const fixture = copyRepoFixture(t);

  fs.writeFileSync(
    path.join(fixture, "scripts", "lib", "bad-shell.mjs"),
    'import { spawn } from "node:child_process";\nspawn("cmd", [], { shell: true });\n',
    "utf8",
  );
  fs.appendFileSync(
    path.join(fixture, "agents", "claude-delegate.md"),
    "\nInspect in-progress runs carefully.\n",
    "utf8",
  );
  fs.appendFileSync(path.join(fixture, "README.md"), "\nAvoid long Rescue runs.\n", "utf8");

  const res = validatePlugin(fixture);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("bad-shell.mjs") && e.includes("shell mode")));
  assert.ok(res.errors.some((e) => e.includes("agents/claude-delegate.md") && e.includes("GLOSSARY.md")));
  assert.ok(res.errors.some((e) => e.includes("README.md") && e.includes("GLOSSARY.md")));
});
