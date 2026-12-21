import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { collectEvidence, readmeDrift, todoDebt } from "../src/evidence.mjs";
import { createLogger } from "../src/logger.mjs";

function makeTempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), `night-court-${prefix}-`));
}

function writePackageJson(dir, scripts) {
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "temp-target", type: "module", scripts }));
}

test("readmeDrift finds a README script mention missing from package.json", async () => {
  const dir = makeTempDir("readme-drift");
  writePackageJson(dir, { "start:local": "node src/server.mjs", test: "node --test" });
  writeFileSync(
    path.join(dir, "README.md"),
    "# Temp target\n\nStart it:\n\n    npm run start\n\nTest it: npm test\n"
  );
  const findings = await readmeDrift(dir);
  assert.equal(findings.length, 1);
  const [finding] = findings;
  assert.equal(finding.kind, "docs-drift");
  assert.equal(finding.id, "docs-drift-readme-npm-run-start");
  assert.equal(finding.safeToFix, true);
  assert.ok(finding.fixHint.includes("start:local"), `fixHint should name the real script: ${finding.fixHint}`);
  assert.ok(finding.evidence.includes("npm run start"));
});

test("todoDebt finds TODO markers and skips node_modules", async () => {
  const dir = makeTempDir("todo-debt");
  mkdirSync(path.join(dir, "src"), { recursive: true });
  mkdirSync(path.join(dir, "node_modules", "noisy-dep"), { recursive: true });
  writeFileSync(path.join(dir, "src", "app.mjs"), "export const value = 1; // TODO: validate input\n");
  writeFileSync(path.join(dir, "node_modules", "noisy-dep", "dep.js"), "// FIXME: never reported\n");
  const findings = await todoDebt(dir);
  assert.equal(findings.length, 1);
  const [finding] = findings;
  assert.equal(finding.kind, "todo-debt");
  assert.equal(finding.id, "todo-debt-src-app-mjs");
  assert.equal(finding.safeToFix, false);
  assert.ok(finding.evidence.includes("TODO"));
});

test("collectEvidence returns findings without throwing when sonar and audit are unavailable", async () => {
  const dir = makeTempDir("collect");
  writePackageJson(dir, { build: "node src/build.mjs" });
  writeFileSync(path.join(dir, "README.md"), "Build with `npm run build`, or start with `npm run start`.\n");
  writeFileSync(path.join(dir, "todo.mjs"), "// FIXME: tidy this up\n");
  const logFile = path.join(dir, "shift.jsonl");
  const logger = createLogger(logFile);
  const config = {
    targetDir: dir,
    cycleMinutes: 25,
    hours: 6.5,
    modelBaseUrl: "https://openrouter.ai/api/v1",
    modelId: "z-ai/glm-5.3:free",
    modelApiKey: "",
    sonarToken: "",
    sonarProject: "",
    sonarOrg: "",
    tirionBin: "tirion",
    runsDir: path.join(dir, "runs"),
    flakyReruns: 2,
    offline: true
  };
  const findings = await collectEvidence(config, logger.log);
  assert.ok(Array.isArray(findings));
  const kinds = new Set(findings.map((finding) => finding.kind));
  assert.ok(kinds.has("docs-drift"));
  assert.ok(kinds.has("todo-debt"));
  for (const finding of findings) {
    assert.equal(typeof finding.id, "string");
    assert.ok(finding.id.length > 0);
    assert.ok(["high", "medium", "low"].includes(finding.severity));
    assert.equal(typeof finding.title, "string");
    assert.equal(typeof finding.evidence, "string");
    assert.equal(typeof finding.safeToFix, "boolean");
    assert.equal(typeof finding.fixHint, "string");
  }
  const logLines = readFileSync(logFile, "utf8").split("\n").filter((line) => line.trim() !== "");
  assert.ok(logLines.length >= 3, `expected several JSONL log lines, got ${logLines.length}`);
  for (const line of logLines) {
    assert.doesNotThrow(() => JSON.parse(line));
  }
});

test("createLogger appends JSONL entries and redacts secret-looking values", () => {
  const dir = makeTempDir("logger");
  const logFile = path.join(dir, "shift.jsonl");
  const logger = createLogger(logFile);
  logger.log("cycle-start", {
    target: "sample-service",
    modelApiKey: "sk-keep-me-out",
    nested: { sonarToken: "tok-1" }
  });
  const lines = readFileSync(logFile, "utf8").split("\n").filter((line) => line.trim() !== "");
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.event, "cycle-start");
  assert.equal(entry.target, "sample-service");
  assert.equal(entry.modelApiKey, "[redacted]");
  assert.equal(entry.nested.sonarToken, "[redacted]");
  assert.notEqual(entry.ts, undefined);
  assert.ok(!lines[0].includes("sk-keep-me-out"));
});
