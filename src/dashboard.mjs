/**
 * Premium static dashboard: the morning verdict sheet as one HTML file.
 * Generated from runs/ data; no external assets, all data escaped.
 * CLI: node src/dashboard.mjs [runsDir] [outFile]
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function verdictBadge(verdict) {
  const kind = verdict === "convicted" ? "bad" : verdict === "acquitted" ? "good" : "warn";
  return `<span class="badge ${kind}">${escapeHtml(verdict)}</span>`;
}

function caseRows(result) {
  const cases = Array.isArray(result?.cases) ? result.cases : [];
  if (cases.length === 0) {
    return `<tr><td colspan="5" class="muted">No cases filed this shift. The repo walks free.</td></tr>`;
  }
  return cases.map((entry) => {
    const finding = entry.finding ?? {};
    const branch = result.fix?.branch === `night-court/${entry.id}` ? result.fix.branch : "—";
    return `<tr>
      <td><code>${escapeHtml(entry.id)}</code></td>
      <td>${escapeHtml(finding.title ?? entry.id)}<div class="muted small">${escapeHtml(finding.evidence ?? "")}</div></td>
      <td>${escapeHtml(finding.severity ?? "")}</td>
      <td>${verdictBadge(entry.verdict)}</td>
      <td><code>${escapeHtml(branch)}</code></td>
    </tr>`;
  }).join("\n");
}

function crewCards(result) {
  const findings = Array.isArray(result?.findings) ? result.findings.length : 0;
  const cases = Array.isArray(result?.cases) ? result.cases.length : 0;
  const crew = [
    ["Scout", "Collects evidence", `${findings} finding(s) gathered`],
    ["Prosecutor", "Files ranked cases", `${cases} case(s) on the docket`],
    ["Fixer", "Hands fixes to Tirion only", escapeHtml(result?.fix?.status ?? "unknown")],
    ["Judge", "Verifies + writes verdict", `tests ${escapeHtml(result?.verification?.tests?.status ?? "unknown")} · gate ${escapeHtml(result?.verification?.gate ?? "unknown")}`]
  ];
  return crew.map(([name, role, did]) => `
    <article class="crew-card">
      <h3>${name}</h3><p class="role">${role}</p><p class="did">${did}</p>
    </article>`).join("\n");
}

export function renderDashboard(summary, result) {
  const cycles = Array.isArray(summary?.cycles) ? summary.cycles : [];
  const started = summary?.startedAt ?? result?.startedAt ?? "—";
  const ended = summary?.endedAt ?? result?.endedAt ?? "—";
  const gate = result?.verification?.gate ?? "unknown";
  const gateKind = gate === "OK" || gate === "passed" ? "good" : gate === "not-configured" ? "warn" : "bad";
  const cycleRows = cycles.map((c) => `<tr>
      <td><code>${escapeHtml(c.runId)}</code></td><td>${escapeHtml(c.startedAt)}</td>
      <td>${escapeHtml(c.findings)}</td><td>${escapeHtml(c.convicted)}</td><td>${escapeHtml(c.fixStatus)}</td>
    </tr>`).join("\n") || `<tr><td colspan="5" class="muted">Single-cycle run.</td></tr>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Night Court — Morning Verdict</title>
<style>
  :root{--ink:#0b0e17;--panel:#12172a;--panel2:#171e36;--line:#2a3357;--text:#eef1ff;--muted:#9aa5c9;--brass:#d8b36a;--good:#3ddc97;--bad:#ff6b7a;--warn:#ffc857}
  *{box-sizing:border-box}body{margin:0;background:radial-gradient(1200px 600px at 70% -10%,#1d2750 0,var(--ink) 55%);color:var(--text);font:16px/1.55 -apple-system,"Segoe UI",Inter,Roboto,sans-serif}
  .wrap{max-width:1080px;margin:0 auto;padding:48px 24px 72px}
  .eyebrow{letter-spacing:.28em;text-transform:uppercase;color:var(--brass);font-size:12px;font-weight:700}
  h1{font-family:Georgia,"Times New Roman",serif;font-size:clamp(38px,6vw,64px);line-height:1.05;margin:10px 0 8px}
  h1 em{color:var(--brass);font-style:italic}
  .sub{color:var(--muted);max-width:720px;font-size:18px}
  .proof{display:flex;flex-wrap:wrap;gap:12px;margin:28px 0}
  .proof div{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:14px 18px;min-width:180px}
  .proof b{display:block;font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
  .proof span{font-size:18px;font-weight:650}
  .badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:13px;font-weight:700;border:1px solid}
  .badge.good{color:var(--good);border-color:var(--good)}.badge.bad{color:var(--bad);border-color:var(--bad)}.badge.warn{color:var(--warn);border-color:var(--warn)}
  .sheet{background:linear-gradient(180deg,var(--panel2),var(--panel));border:1px solid var(--line);border-radius:20px;padding:28px;margin:24px 0;box-shadow:0 24px 60px rgba(0,0,0,.45)}
  h2{font-family:Georgia,serif;font-size:28px;margin:0 0 16px}
  table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:12px 10px;border-bottom:1px solid var(--line);vertical-align:top}
  th{color:var(--muted);font-size:12px;letter-spacing:.14em;text-transform:uppercase}
  code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--brass)}
  .muted{color:var(--muted)}.small{font-size:13px;margin-top:4px}
  .crew{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:24px 0}
  .crew-card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:20px}
  .crew-card h3{font-family:Georgia,serif;margin:0 0 4px;font-size:22px;color:var(--brass)}
  .role{color:var(--muted);margin:0 0 10px}.did{margin:0;font-weight:600}
  footer{color:var(--muted);margin-top:36px;font-size:14px}
</style></head><body><main class="wrap">
  <p class="eyebrow">Night Court · WeMakeDevs Night Shift</p>
  <h1>The repo stood trial <em>overnight.</em></h1>
  <p class="sub">An Omega agent crew collected evidence, filed cases, handed convicted fixes to Tirion on branches, and let the SonarQube gate judge. Nothing merged without you.</p>
  <section class="proof">
    <div><b>Shift start</b><span>${escapeHtml(started)}</span></div>
    <div><b>Shift end</b><span>${escapeHtml(ended)}</span></div>
    <div><b>Cycles</b><span>${escapeHtml(cycles.length || 1)}</span></div>
    <div><b>SonarQube gate</b><span class="badge ${gateKind}">${escapeHtml(gate)}</span></div>
  </section>
  <section class="crew">${crewCards(result)}</section>
  <section class="sheet"><h2>Morning verdict sheet</h2>
    <table><thead><tr><th>Case</th><th>Charge &amp; evidence</th><th>Severity</th><th>Verdict</th><th>Branch</th></tr></thead>
    <tbody>${caseRows(result)}</tbody></table>
  </section>
  <section class="sheet"><h2>Shift log</h2>
    <table><thead><tr><th>Cycle</th><th>Started</th><th>Findings</th><th>Convicted</th><th>Fix</th></tr></thead>
    <tbody>${cycleRows}</tbody></table>
  </section>
  <footer>Built with Tirion · run on Omega · gated by SonarQube. Honest logs: failures and skipped checks are stated in the morning report, never hidden.</footer>
</main></body></html>`;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function buildDashboard(runsDir = "runs", outFile = "dashboard.html") {
  const summary = readJson(path.join(runsDir, "shift-summary.json"));
  let result = null;
  if (existsSync(runsDir)) {
    const results = readdirSync(runsDir).filter((f) => f.endsWith(".result.json")).sort();
    if (results.length > 0) {
      result = readJson(path.join(runsDir, results.at(-1)));
    }
  }
  writeFileSync(outFile, renderDashboard(summary, result));
  return outFile;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = buildDashboard(process.argv[2] ?? "runs", process.argv[3] ?? "dashboard.html");
  process.stdout.write(`dashboard written: ${out}\n`);
}
