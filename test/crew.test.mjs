import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.mjs";
import { runCycle } from "../src/crew.mjs";
import { renderDashboard } from "../src/dashboard.mjs";
import { renderMorningReport } from "../src/report.mjs";

function tempTarget() {
  const dir = mkdtempSync(path.join(tmpdir(), "night-court-"));
  cpSync("sample-service", path.join(dir, "sample-service"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });
  const fakeTirion = path.join(dir, "fake-tirion.sh");
  writeFileSync(fakeTirion, "#!/bin/sh\necho \"fake tirion: $@\" >> tirion-calls.log\nexit 0\n");
  chmodSync(fakeTirion, 0o755);
  return { dir, fakeTirion };
}

test("offline cycle completes, files cases, checkpoints, hands fix to tirion", async () => {
  const { dir, fakeTirion } = tempTarget();
  const config = {
    ...loadConfig({}),
    targetDir: path.join(dir, "sample-service"),
    runsDir: path.join(dir, "runs"),
    flakyReruns: 2,
    tirionBin: fakeTirion,
    offline: true
  };
  const events = [];
  const checkpointFile = path.join(dir, "runs", "test.checkpoint.json");
  const result = await runCycle({
    config, runId: "test", log: (event) => events.push(event), checkpointFile
  });
  assert.ok(result.findings.some((f) => f.kind === "docs-drift"), "docs drift found");
  assert.ok(result.cases.length > 0, "cases filed");
  assert.ok(existsSync(checkpointFile), "checkpoint saved");
  assert.ok(["fix-applied", "fix-already-applied"].includes(result.fix.status), `fix handed off: ${result.fix.status}`);
  assert.ok(existsSync(path.join(dir, "sample-service", "tirion-calls.log")), "tirion was invoked");
});

test("morning report is honest about offline mode and failures", () => {
  const md = renderMorningReport({
    findings: [], cases: [],
    fix: { status: "fix-failed", reason: "tirion missing" },
    verification: { tests: { status: "failed" }, gate: "not-configured" }
  }, { runId: "r1", targetDir: "sample-service", offline: true, startedAt: "2026-12-21T00:00:00Z", endedAt: "2026-12-21T06:30:00Z" });
  assert.match(md, /Morning Verdict/);
  assert.match(md, /Offline mode/);
  assert.match(md, /fix hand-off failed/);
  assert.match(md, /6 h 30 min/);
});

test("dashboard escapes data and shows gate badge", () => {
  const html = renderDashboard(
    { startedAt: "2026-12-21T00:00:00Z", endedAt: "2026-12-21T06:30:00Z", cycles: [] },
    {
      findings: [{}],
      cases: [{ id: "x", verdict: "convicted", finding: { title: "<script>alert(1)</script>", evidence: "e", severity: "high" } }],
      fix: { status: "fix-applied", branch: "night-court/x" },
      verification: { tests: { status: "passed" }, gate: "OK" }
    }
  );
  assert.ok(!html.includes("<script>alert(1)</script>"), "title escaped");
  assert.match(html, /Morning verdict sheet/);
  assert.match(html, />OK</);
});
