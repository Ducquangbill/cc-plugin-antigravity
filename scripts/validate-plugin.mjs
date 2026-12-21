import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REQUIRED_MANIFEST_STRINGS = [
  "$schema",
  "name",
  "displayName",
  "version",
  "description",
  "author",
  "license",
  "homepage",
  "repository",
  "logo",
];

const EXPECTED_SKILLS = [
  "claude",
  "claude-adversarial-review",
  "claude-cancel",
  "claude-rescue",
  "claude-result",
  "claude-review",
  "claude-setup",
  "claude-status",
];

const REQUIRED_SCHEMAS = [
  "review-output.schema.json",
  "stop-review-gate.schema.json",
];

function readJson(filePath, label, errors) {
  if (!fs.existsSync(filePath)) {
    errors.push(`Missing ${label}`);
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      errors.push(`${label} must be a JSON object`);
      return null;
    }
    return parsed;
  } catch (err) {
    errors.push(`Invalid JSON in ${label}: ${err.message}`);
    return null;
  }
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function parseScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "[]") return [];
  if (trimmed.startsWith("\"") && trimmed.endsWith("\"") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((item) => parseScalar(item));
  }
  return trimmed;
}

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;
  const lines = match[1].split(/\r?\n/);
  const data = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      i += 1;
      continue;
    }
    const key = kv[1];
    const rest = kv[2].trim();

    if (rest === ">-" || rest === ">" || rest === "|-" || rest === "|") {
      const block = [];
      i += 1;
      while (i < lines.length && (/^\s+/.test(lines[i]) || !lines[i].trim())) {
        if (lines[i].trim()) block.push(lines[i].trim());
        i += 1;
      }
      data[key] = block.join(rest.startsWith("|") ? "\n" : " ");
      continue;
    }

    if (rest === "") {
      const items = [];
      let j = i + 1;
      while (j < lines.length && /^\s*-\s+/.test(lines[j])) {
        items.push(parseScalar(lines[j].replace(/^\s*-\s+/, "")));
        j += 1;
      }
      if (items.length > 0) {
        data[key] = items;
        i = j;
        continue;
      }
      data[key] = "";
      i += 1;
      continue;
    }

    data[key] = parseScalar(rest);
    i += 1;
  }

  return { data, body: content.slice(match[0].length) };
}

function validateManifest(rootDir, errors) {
  const manifest = readJson(path.join(rootDir, "plugin.json"), "plugin.json", errors);
  if (!manifest) return;

  for (const field of REQUIRED_MANIFEST_STRINGS) {
    if (!isNonEmptyString(manifest[field])) {
      errors.push(`plugin.json missing non-empty string field "${field}"`);
    }
  }

  if (manifest.logo && isNonEmptyString(manifest.logo)) {
    const logoPath = path.resolve(rootDir, manifest.logo);
    if (!fs.existsSync(logoPath) || !fs.statSync(logoPath).isFile()) {
      errors.push(`plugin.json logo file not found: ${manifest.logo}`);
    }
  }

  if (
    !Array.isArray(manifest.keywords) ||
    manifest.keywords.length === 0 ||
    !manifest.keywords.every(isNonEmptyString)
  ) {
    errors.push(`plugin.json field "keywords" must be a non-empty array of strings`);
  }

  if (
    !Array.isArray(manifest.suggestedPrompts) ||
    manifest.suggestedPrompts.length !== 3 ||
    !manifest.suggestedPrompts.every(isNonEmptyString)
  ) {
    errors.push(`plugin.json field "suggestedPrompts" must contain exactly 3 non-empty strings`);
  }
}

function validateHooks(rootDir, errors) {
  const hooks = readJson(path.join(rootDir, "hooks.json"), "hooks.json", errors);
  if (!hooks) return;

  const groups = Object.entries(hooks);
  if (groups.length === 0) {
    errors.push("hooks.json must define at least one hook group");
    return;
  }

  for (const [groupName, events] of groups) {
    if (!events || typeof events !== "object" || Array.isArray(events)) {
      errors.push(`hooks.json group "${groupName}" must be an object`);
      continue;
    }
    const eventEntries = Object.entries(events);
    if (eventEntries.length === 0) {
      errors.push(`hooks.json group "${groupName}" must define at least one event`);
      continue;
    }
    for (const [eventName, entries] of eventEntries) {
      if (!Array.isArray(entries) || entries.length === 0) {
        errors.push(`hooks.json ${groupName}.${eventName} must be a non-empty array`);
        continue;
      }
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (!entry || typeof entry !== "object" || entry.type !== "command" || !isNonEmptyString(entry.command)) {
          errors.push(`hooks.json ${groupName}.${eventName}[${i}] must have type "command" and non-empty command`);
          continue;
        }
        const scriptMatch = entry.command.match(/^node\s+(?:"([^"]+)"|'([^']+)'|(\S+))/);
        if (scriptMatch) {
          const scriptRel = scriptMatch[1] || scriptMatch[2] || scriptMatch[3];
          const scriptPath = path.resolve(rootDir, scriptRel);
          if (!fs.existsSync(scriptPath) || !fs.statSync(scriptPath).isFile()) {
            errors.push(`hooks.json ${groupName}.${eventName}[${i}] script not found: ${scriptRel}`);
          }
        }
      }
    }
  }
}

function validateAgent(rootDir, errors) {
  const rel = "agents/claude-delegate.md";
  const agentPath = path.join(rootDir, rel);
  if (!fs.existsSync(agentPath)) {
    errors.push(`Missing ${rel}`);
    return;
  }
  const parsed = parseFrontmatter(fs.readFileSync(agentPath, "utf8"));
  if (!parsed) {
    errors.push(`${rel} missing valid YAML frontmatter`);
    return;
  }
  const { data } = parsed;
  if (!isNonEmptyString(data.name)) errors.push(`${rel} missing non-empty "name"`);
  if (!isNonEmptyString(data.description)) errors.push(`${rel} missing non-empty "description"`);
  if (data.subagent !== true) errors.push(`${rel} must set subagent: true`);
  if (data.mainAgent !== false) errors.push(`${rel} must set mainAgent: false`);
  if (data.model !== "flash_lite") errors.push(`${rel} must set model: flash_lite`);
  if (!Array.isArray(data.tools) || data.tools.length === 0 || !data.tools.every(isNonEmptyString)) {
    errors.push(`${rel} must define a non-empty "tools" list`);
  }
  if (/(?<!never\s+)set\s+`?CLAUDE_PLUGIN_ALLOW_BYPASS=1/i.test(parsed.body)) {
    errors.push(`${rel} must not instruct the agent to set CLAUDE_PLUGIN_ALLOW_BYPASS=1`);
  }
}

function validateSkills(rootDir, errors) {
  const skillsDir = path.join(rootDir, "skills");
  if (!fs.existsSync(skillsDir) || !fs.statSync(skillsDir).isDirectory()) {
    errors.push("Missing skills directory");
    return;
  }
  const foundDirs = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  for (const expected of EXPECTED_SKILLS) {
    if (!foundDirs.includes(expected)) {
      errors.push(`Missing expected skill directory skills/${expected}`);
    }
  }

  for (const dirName of foundDirs) {
    const rel = `skills/${dirName}/SKILL.md`;
    const skillPath = path.join(skillsDir, dirName, "SKILL.md");
    if (!fs.existsSync(skillPath)) {
      errors.push(`Missing ${rel}`);
      continue;
    }
    const content = fs.readFileSync(skillPath, "utf8");
    const parsed = parseFrontmatter(content);
    if (!parsed) {
      errors.push(`${rel} missing valid YAML frontmatter`);
      continue;
    }
    if (parsed.data.name !== dirName) {
      errors.push(`${rel} frontmatter name "${parsed.data.name}" must match directory "${dirName}"`);
    }
    if (!isNonEmptyString(parsed.data.description)) {
      errors.push(`${rel} missing non-empty "description"`);
    }
    if (!parsed.body.includes("../../scripts/claude-companion.mjs")) {
      errors.push(`${rel} must reference ../../scripts/claude-companion.mjs`);
    }
    if (content.toLowerCase().includes("two directories above")) {
      errors.push(`${rel} must not contain "two directories above"`);
    }
  }
}

function validateRules(rootDir, errors) {
  const rel = "rules/AGENTS.md";
  const rulesPath = path.join(rootDir, rel);
  if (!fs.existsSync(rulesPath)) {
    errors.push(`Missing ${rel}`);
    return;
  }
  const content = fs.readFileSync(rulesPath, "utf8");
  if (!content.includes("claude-delegate")) {
    errors.push(`${rel} must reference claude-delegate`);
  }
}

function validateSchemas(rootDir, errors) {
  const schemasDir = path.join(rootDir, "schemas");
  if (!fs.existsSync(schemasDir) || !fs.statSync(schemasDir).isDirectory()) {
    errors.push("Missing schemas directory");
    return;
  }
  const files = fs.readdirSync(schemasDir).filter((name) => name.endsWith(".json")).sort();
  for (const required of REQUIRED_SCHEMAS) {
    if (!files.includes(required)) {
      errors.push(`Missing required schema schemas/${required}`);
    }
  }
  for (const fileName of files) {
    readJson(path.join(schemasDir, fileName), `schemas/${fileName}`, errors);
  }
}

function listMjsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listMjsFiles(full));
    } else if (entry.name.endsWith(".mjs")) {
      results.push(full);
    }
  }
  return results;
}

const PLATFORM_JOIN_RE = /path\.(?:win32|posix)\.join\s*\(/;
const SHELL_TRUE_RE = /\bshell\s*:\s*true\b/;
const AVOIDED_RUN_TERM_RE = /\b(?:rescue|gate|in-progress|active|recent)\s+runs?\b/i;

function validateScripts(rootDir, errors) {
  const scriptsDir = path.join(rootDir, "scripts");
  if (!fs.existsSync(scriptsDir) || !fs.statSync(scriptsDir).isDirectory()) {
    errors.push("Missing scripts directory");
    return;
  }
  for (const filePath of listMjsFiles(scriptsDir)) {
    const rel = path.relative(rootDir, filePath).replace(/\\/g, "/");
    const content = fs.readFileSync(filePath, "utf8");
    const match = content.match(PLATFORM_JOIN_RE);
    if (match) {
      errors.push(`${rel} must use path.join instead of ${match[0].replace(/\s*\($/, "")}`);
    }
    if (SHELL_TRUE_RE.test(content)) {
      errors.push(`${rel} must not enable shell mode (use buildSpawnInvocation instead)`);
    }
  }
}

function validateGlossaryTerms(rootDir, errors) {
  const targets = ["agents/claude-delegate.md", "README.md"];
  const skillsDir = path.join(rootDir, "skills");
  if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        targets.push(`skills/${entry.name}/SKILL.md`);
      }
    }
  }
  for (const rel of targets) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) continue;
    const content = fs.readFileSync(full, "utf8");
    const match = content.match(AVOIDED_RUN_TERM_RE);
    if (match) {
      errors.push(`${rel} uses avoided GLOSSARY.md phrase "${match[0]}" (use "job"/"check" instead of "run")`);
    }
  }
}

function validatePackageJson(rootDir, errors) {
  const pkgPath = path.join(rootDir, "package.json");
  if (!fs.existsSync(pkgPath)) return;
  const pkg = readJson(pkgPath, "package.json", errors);
  if (!pkg) return;
  const testScript = pkg.scripts?.test;
  if (typeof testScript !== "string" || testScript.includes("*") || /\bnode\s+--test\s+tests\s*$/.test(testScript)) {
    errors.push(`package.json scripts.test must use bare "node --test" (got "${testScript}")`);
  }
}

export function validatePlugin(rootDir) {
  const errors = [];
  validateManifest(rootDir, errors);
  validateHooks(rootDir, errors);
  validateAgent(rootDir, errors);
  validateSkills(rootDir, errors);
  validateRules(rootDir, errors);
  validateSchemas(rootDir, errors);
  validateScripts(rootDir, errors);
  validateGlossaryTerms(rootDir, errors);
  validatePackageJson(rootDir, errors);
  return { ok: errors.length === 0, errors };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = validatePlugin(rootDir);
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`ERROR: ${err}`);
    }
    process.exitCode = 1;
  } else {
    console.log("Plugin structure validation passed.");
  }
}
