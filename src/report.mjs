/**
 * Morning verdict report: the handover a human actually reads.
 * Honest by construction: failures, skipped checks and offline mode are
 * stated, never dressed up as wins.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

function cell(value) {
  return String(value ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");
}

function durationText(startedAt, endedAt) {
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) {
    return "unknown";
  }
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

function verdictRows(result) {
  const cases = Array.isArray(result.cases) ? result.cases : [];
  if (cases.length === 0) {
    return "| - | No cases filed | - | acquitted | Nothing to fix | - |";
  }
  return cases.map((entry) => {
    const finding = entry.finding ?? {};
    const isFixed = result.fix?.branch === `night-court/${entry.id}`;
    const action = isFixed
      ? `Fix handed to Tirion (${result.fix.status})`
      : entry.verdict === "convicted" ? "Queued for a later cycle" : "Left for a human";
    const branch = isFixed ? result.fix.branch : "-";
    return `| ${cell(entry.id)} | ${cell(finding.title ?? entry.id)} | ${cell(finding.evidence ?? "")} | ${cell(entry.verdict)} | ${cell(action)} | ${cell(branch)} |`;
  }).join("\n");
}

function problems(result, meta) {
  const lines = [];
  if (meta.offline) {
    lines.push("- Offline mode: no model key was configured, so prosecutor/judge used deterministic ranking instead of model reasoning.");
  }
  if (result.fix?.status === "fix-failed") {
    lines.push(`- The fix hand-off failed: ${result.fix.reason ?? "unknown reason"}. No code was changed by the crew.`);
  }
  if (result.verification?.tests?.status === "failed") {
    lines.push("- Verification tests failed after the fix attempt. Treat the branch as guilty until proven innocent.");
  }
  if (result.verification?.gate === "not-configured") {
    lines.push("- SonarQube gate was not configured for this run, so no gate verdict is claimed.");
  }
  if (lines.length === 0) {
    lines.push("- Nothing broke. Suspicious, but the log backs it up.");
  }
  return lines.join("\n");
}

export function renderMorningReport(result, meta = {}) {
  const startedAt = meta.startedAt ?? result.startedAt ?? "";
  const endedAt = meta.endedAt ?? result.endedAt ?? "";
  const gate = result.verification?.gate ?? "unknown";
  const tests = result.verification?.tests?.status ?? "unknown";
  return [
    "# Night Court — Morning Verdict",
    "",
    `Run \`${meta.runId ?? result.runId ?? "unknown"}\` · target \`${meta.targetDir ?? "unknown"}\` · ` +
      `${startedAt} → ${endedAt} (${durationText(startedAt, endedAt)})`,
    "",
    "Your repo stood trial overnight. Nothing was merged to main; every fix sits on its own branch for your review.",
    "",
    "## Verdict sheet",
    "",
    "| Case | Charge | Evidence | Verdict | Action | Branch |",
    "|---|---|---|---|---|---|",
    verdictRows(result),
    "",
    "## Court record",
    "",
    `- Findings collected: ${Array.isArray(result.findings) ? result.findings.length : 0}`,
    `- Fix status: ${result.fix?.status ?? "unknown"}${result.fix?.branch ? ` on \`${result.fix.branch}\`` : ""}`,
    `- Verification tests: ${tests}`,
    `- SonarQube quality gate: ${gate}${meta.commitSha ? ` (commit \`${meta.commitSha}\`)` : ""}`,
    "",
    "## What went wrong",
    "",
    problems(result, meta),
    "",
    "## For the human",
    "",
    "1. Review each `night-court/*` branch diff; merge only what you would have written yourself.",
    "2. Cases marked needs-human are real but not safe to auto-fix; they are yours.",
    "3. If a flaky test was convicted, check the quarantine/fix before trusting CI again.",
    ""
  ].join("\n");
}

export function writeMorningReport(runsDir, runId, result, meta = {}) {
  mkdirSync(runsDir, { recursive: true });
  const file = path.join(runsDir, `${runId}.md`);
  writeFileSync(file, renderMorningReport(result, { ...meta, runId }));
  return file;
}
