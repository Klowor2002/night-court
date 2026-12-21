import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const NPM_RUN_PATTERN = /npm run ([A-Za-z0-9:_-]+)/g;
const TODO_PATTERN = /\b(TODO|FIXME)\b/;
const SKIP_DIRS = new Set(["node_modules", ".git"]);
const TEST_TIMEOUT_MS = 120_000;
const AUDIT_TIMEOUT_MS = 30_000;
const SONAR_TIMEOUT_MS = 30_000;
const SONAR_SEVERITY_MAP = new Map([
  ["BLOCKER", "high"],
  ["CRITICAL", "high"],
  ["MAJOR", "medium"],
  ["MINOR", "low"],
  ["INFO", "low"]
]);

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function readTextFile(filePath) {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    // A missing or unreadable file is an expected condition for some targets.
    return null;
  }
}

function readScripts(packageJsonPath) {
  const raw = readTextFile(packageJsonPath);
  if (raw === null) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      && parsed.scripts !== null && typeof parsed.scripts === "object" && !Array.isArray(parsed.scripts)) {
      return parsed.scripts;
    }
  } catch {
    // An unparsable package.json is treated as "no scripts known".
  }
  return {};
}

export async function readmeDrift(targetDir) {
  const target = path.resolve(targetDir);
  const readme = readTextFile(path.join(target, "README.md"))
    ?? readTextFile(path.join(target, "readme.md"));
  if (readme === null) {
    return [];
  }
  const scripts = readScripts(path.join(target, "package.json"));
  const scriptNames = Object.keys(scripts);
  const findings = [];
  const reported = new Set();
  readme.split(/\r?\n/).forEach((line, lineNumber) => {
    for (const match of line.matchAll(NPM_RUN_PATTERN)) {
      const name = match[1];
      if (reported.has(name) || Object.hasOwn(scripts, name)) {
        continue;
      }
      reported.add(name);
      const replacement = scriptNames.find((script) => script.split(":")[0] === name) ?? "";
      findings.push({
        id: `docs-drift-readme-npm-run-${name}`,
        kind: "docs-drift",
        severity: "low",
        title: `README references missing script "${name}"`,
        detail: `README.md line ${lineNumber + 1} says \`npm run ${name}\`, but package.json has no "${name}" script.`
          + ` Known scripts: ${scriptNames.length > 0 ? scriptNames.join(", ") : "(none)"}.`,
        evidence: line.trim(),
        safeToFix: true,
        fixHint: replacement === ""
          ? `Update README.md so \`npm run ${name}\` points at a script that exists in package.json.`
          : `Update README.md to the real script name: \`npm run ${replacement}\`.`
      });
    }
  });
  return findings;
}

function listSourceFiles(dir) {
  const files = [];
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    // An unreadable directory is skipped.
    return files;
  }
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        files.push(...listSourceFiles(entryPath));
      }
    } else if (entry.isFile() && (entry.name.endsWith(".js") || entry.name.endsWith(".mjs"))) {
      files.push(entryPath);
    }
  }
  return files;
}

function slug(text) {
  return text.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export async function todoDebt(targetDir) {
  const target = path.resolve(targetDir);
  const findings = [];
  for (const filePath of listSourceFiles(target)) {
    const content = readTextFile(filePath);
    if (content === null) {
      continue;
    }
    const lines = content.split(/\r?\n/);
    let firstHit = null;
    let hitCount = 0;
    lines.forEach((line, index) => {
      if (TODO_PATTERN.test(line)) {
        hitCount += 1;
        if (firstHit === null) {
          firstHit = { line: index + 1, text: line.trim() };
        }
      }
    });
    if (firstHit === null) {
      continue;
    }
    const relative = path.relative(target, filePath);
    findings.push({
      id: `todo-debt-${slug(relative)}`,
      kind: "todo-debt",
      severity: "low",
      title: `TODO/FIXME debt in ${relative}`,
      detail: `${hitCount} TODO/FIXME marker(s); first on line ${firstHit.line} of ${relative}.`,
      evidence: firstHit.text,
      safeToFix: false,
      fixHint: `Triage the TODO/FIXME markers in ${relative} manually; unfinished work is not safe to auto-fix.`
    });
  }
  return findings;
}

function npmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function runCommand(command, args, cwd, timeoutMs) {
  try {
    const result = spawnSync(command, args, {
      cwd,
      timeout: timeoutMs,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024
    });
    if (result.error) {
      return { ok: false, status: null, stdout: "", stderr: result.error.message, timedOut: false };
    }
    return {
      ok: true,
      status: result.status,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
      stderr: typeof result.stderr === "string" ? result.stderr : "",
      timedOut: result.status === null || result.signal === "SIGTERM"
    };
  } catch (error) {
    return { ok: false, status: null, stdout: "", stderr: errorMessage(error), timedOut: false };
  }
}

export async function flakyTests(config, log) {
  const target = path.resolve(config.targetDir);
  const scripts = readScripts(path.join(target, "package.json"));
  if (!Object.hasOwn(scripts, "test")) {
    log("flaky-tests skipped", { reason: "target has no test script", target: config.targetDir });
    return [];
  }
  const reruns = Math.max(1, Number(config.flakyReruns) || 1);
  const outcomes = [];
  for (let run = 1; run <= reruns; run += 1) {
    const result = runCommand(npmCommand(), ["test", "--silent"], target, TEST_TIMEOUT_MS);
    if (!result.ok) {
      log("flaky-tests unavailable", { reason: result.stderr, target: config.targetDir });
      return [];
    }
    outcomes.push({ run, passed: result.status === 0, timedOut: result.timedOut });
    log("flaky-test run", { run, passed: result.status === 0 });
  }
  const passCount = outcomes.filter((outcome) => outcome.passed).length;
  if (passCount === 0 || passCount === outcomes.length) {
    log("flaky-tests stable", { passCount, reruns: outcomes.length });
    return [];
  }
  return [{
    id: "flaky-test-npm-test",
    kind: "flaky-test",
    severity: "high",
    title: "Target test suite is flaky",
    detail: `The target test script passed ${passCount} of ${outcomes.length} identical reruns; `
      + "different verdicts for unchanged code point at timing-sensitive tests.",
    evidence: outcomes.map((outcome) => `run ${outcome.run}:${outcome.passed ? "pass" : "fail"}`).join(" "),
    safeToFix: true,
    fixHint: "Make the timing-sensitive test deterministic (inject a clock or relax the threshold), "
      + "then rerun the suite flakyReruns times to confirm it is stable."
  }];
}

function basicAuthToken(token) {
  return Buffer.from(`${token}:`, "utf8").toString("base64");
}

function sonarLine(issue) {
  if (typeof issue.line === "number") {
    return issue.line;
  }
  if (issue.textRange !== null && typeof issue.textRange === "object"
    && typeof issue.textRange.startLine === "number") {
    return issue.textRange.startLine;
  }
  return 0;
}

function sonarFinding(issue) {
  const message = typeof issue.message === "string" ? issue.message : "(no message)";
  const safeToFix = (issue.severity === "MINOR" || issue.severity === "INFO")
    && issue.type === "CODE_SMELL";
  return {
    id: `sonar-issue-${issue.key}`,
    kind: "sonar-issue",
    severity: SONAR_SEVERITY_MAP.get(issue.severity) ?? "low",
    title: `SonarQube ${String(issue.severity).toLowerCase()} ${String(issue.type).toLowerCase()} (${issue.rule})`,
    detail: `${message} (rule ${issue.rule}, ${issue.component}:${sonarLine(issue)})`,
    evidence: JSON.stringify({
      key: issue.key,
      rule: issue.rule,
      severity: issue.severity,
      type: issue.type,
      component: issue.component,
      line: sonarLine(issue),
      message
    }),
    safeToFix,
    fixHint: safeToFix
      ? "Low-risk code smell: apply the rule remediation and rerun the target tests."
      : "Needs human review before any change; not marked safe to auto-fix."
  };
}

export async function sonarIssues(config, log) {
  if (config.sonarToken === "" || config.sonarProject === "") {
    log("sonar skipped", { reason: "SONAR_TOKEN and SONAR_PROJECT are not both configured" });
    return [];
  }
  const url = `https://sonarcloud.io/api/issues/search?componentKeys=${encodeURIComponent(config.sonarProject)}`
    + "&resolved=false&ps=50";
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Basic ${basicAuthToken(config.sonarToken)}` },
      signal: AbortSignal.timeout(SONAR_TIMEOUT_MS)
    });
    if (!response.ok) {
      log("sonar fetch failed", { status: response.status });
      return [];
    }
    const payload = await response.json();
    const issues = Array.isArray(payload.issues) ? payload.issues : [];
    log("sonar issues fetched", { count: issues.length });
    return issues
      .filter((issue) => issue !== null && typeof issue === "object")
      .map(sonarFinding);
  } catch (error) {
    log("sonar unavailable", { error: errorMessage(error) });
    return [];
  }
}

function auditSeverity(counts) {
  if ((counts.critical ?? 0) > 0 || (counts.high ?? 0) > 0) {
    return "high";
  }
  if ((counts.moderate ?? 0) > 0) {
    return "medium";
  }
  return "low";
}

export async function npmAudit(targetDir, log) {
  const target = path.resolve(targetDir);
  if (readTextFile(path.join(target, "package.json")) === null) {
    log("npm audit skipped", { reason: "target has no package.json" });
    return [];
  }
  const result = runCommand(npmCommand(), ["audit", "--json"], target, AUDIT_TIMEOUT_MS);
  let report = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    // npm audit output was not JSON (npm missing, network failure, or no lockfile).
  }
  const counts = report !== null && report.metadata !== null && typeof report.metadata === "object"
    && report.metadata.vulnerabilities !== null && typeof report.metadata.vulnerabilities === "object"
    && typeof report.metadata.vulnerabilities.total === "number"
    ? report.metadata.vulnerabilities
    : null;
  if (counts === null) {
    log("npm audit unavailable", {
      reason: result.stderr === "" ? "no vulnerability metadata returned" : result.stderr
    });
    return [];
  }
  const total = counts.total ?? 0;
  if (total <= 0) {
    log("npm audit clean", { total: 0 });
    return [];
  }
  log("npm audit reported vulnerabilities", { total });
  return [{
    id: "npm-audit-summary",
    kind: "npm-audit",
    severity: auditSeverity(counts),
    title: `npm audit reports ${total} known vulnerabilities in dependencies`,
    detail: `Target dependency tree has ${total} vulnerabilities `
      + `(critical ${counts.critical ?? 0}, high ${counts.high ?? 0}, moderate ${counts.moderate ?? 0}, `
      + `low ${counts.low ?? 0}, info ${counts.info ?? 0}).`,
    evidence: `critical=${counts.critical ?? 0};high=${counts.high ?? 0};moderate=${counts.moderate ?? 0};`
      + `low=${counts.low ?? 0};info=${counts.info ?? 0};total=${total}`,
    safeToFix: false,
    fixHint: "Review advisories with npm audit, then upgrade or pin patched versions manually; "
      + "dependency changes are not auto-fixed."
  }];
}

export async function collectEvidence(config, log) {
  const collectors = [
    { name: "readme-drift", run: () => readmeDrift(config.targetDir) },
    { name: "todo-debt", run: () => todoDebt(config.targetDir) },
    { name: "flaky-tests", run: () => flakyTests(config, log) },
    { name: "sonar-issues", run: () => sonarIssues(config, log) },
    { name: "npm-audit", run: () => npmAudit(config.targetDir, log) }
  ];
  const findings = [];
  for (const collector of collectors) {
    try {
      findings.push(...await collector.run());
    } catch (error) {
      log("collector failed", { collector: collector.name, error: errorMessage(error) });
    }
  }
  log("evidence collected", { count: findings.length });
  return findings;
}
