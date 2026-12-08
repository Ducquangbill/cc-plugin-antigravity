export function renderSetup(info) {
  const lines = [
    `Claude CLI:  ${info.installed ? `OK (${info.version})` : "NOT FOUND"}`,
    `Auth:        ${info.authenticated ? `OK (${info.auth?.authMethod || "ANTHROPIC_API_KEY"})` : "NOT LOGGED IN"}`,
    `Review gate: ${info.stopReviewGate ? "ENABLED (Stop hook)" : "DISABLED"}`,
  ];
  if (!info.installed) {
    lines.push("", "Install Claude Code: https://code.claude.com");
  } else if (!info.authenticated) {
    lines.push("", "Authenticate by running: claude auth login");
  }
  return lines.join("\n");
}

export function renderReviewStructured(data) {
  const lines = [];
  if (data.verdict) {
    lines.push(`Verdict: ${data.verdict}`);
  }
  if (data.summary) {
    lines.push(data.summary);
  }

  const findings = Array.isArray(data.findings) ? data.findings : [];
  if (findings.length === 0) {
    lines.push("", "No findings.");
  } else {
    lines.push("", `Findings (${findings.length}):`);
    for (const f of findings) {
      const sev = (f.severity || "info").toUpperCase();
      const loc = f.file ? (f.line ? `${f.file}:${f.line}` : f.file) : "general";
      lines.push(`- [${sev}] ${loc} — ${f.title}`);
      if (f.detail) lines.push(`  ${f.detail}`);
      if (f.suggestion) lines.push(`  Fix: ${f.suggestion}`);
    }
  }

  if (Array.isArray(data.next_steps) && data.next_steps.length > 0) {
    lines.push("", "Next steps:");
    for (const step of data.next_steps) {
      lines.push(`- ${step}`);
    }
  }
  return lines.join("\n");
}

export function renderJobResult(job) {
  const lines = [`Job: ${job.id} (${job.kind}) — ${job.status}`];
  if (job.target) lines.push(`Target: ${job.target}`);
  if (job.model) lines.push(`Model: ${job.model}`);
  if (typeof job.durationMs === "number") {
    lines.push(`Duration: ${(job.durationMs / 1000).toFixed(1)}s`);
  }
  if (typeof job.costUsd === "number") {
    lines.push(`Cost: $${job.costUsd.toFixed(4)}`);
  }
  lines.push("");

  if (job.status === "failed") {
    lines.push(`Error: ${job.error || "Unknown error"}`);
  } else if (job.status === "running") {
    lines.push("Still running. Check `/claude status` or wait and run `/claude result` again.");
  } else if (job.structuredOutput && typeof job.structuredOutput === "object") {
    lines.push(renderReviewStructured(job.structuredOutput));
  } else {
    lines.push(job.result || "(no output)");
  }

  if (job.sessionId) {
    lines.push("", `Resume in Claude Code: claude --resume ${job.sessionId}`);
  }
  return lines.join("\n");
}

export function renderStatusList(jobs) {
  if (jobs.length === 0) {
    return "No Claude jobs recorded for this workspace.";
  }
  const lines = ["ID              KIND                 STATUS      CREATED              SESSION"];
  for (const j of jobs.slice(0, 15)) {
    const id = String(j.id).padEnd(15);
    const kind = String(j.kind).padEnd(20);
    const status = String(j.status).padEnd(11);
    const created = String(j.createdAt || "").slice(0, 19).replace("T", " ").padEnd(20);
    const session = j.sessionId ? j.sessionId.slice(0, 12) : "-";
    lines.push(`${id} ${kind} ${status} ${created} ${session}`);
  }
  return lines.join("\n");
}
