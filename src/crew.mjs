/**
 * The Night Court agent crew on Omega.
 *
 * Workflow: input -> scout (collect_evidence) -> prosecutor -> fixer
 * (apply_fix for the top convicted safe case) -> verifier (verify_fix)
 * -> judge -> output.
 *
 * Offline mode uses the deterministic Echo provider, so the agent answers are
 * echoed prompts rather than model verdicts; case and verdict parsing then
 * falls back to deterministic ranking, which is logged honestly. Secrets from
 * `config` are never logged field by field.
 */

import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  AgentWorkflowRunner,
  EchoModelProvider,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  chatCompletionsModel,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { collectEvidence } from "./evidence.mjs";

const execFileAsync = promisify(execFile);

const TIRION_TIMEOUT_MS = 10 * 60 * 1000;
const TIRION_MAX_OUTPUT_LINES = 20;
const SONAR_GATE_TIMEOUT_MS = 30_000;
const SEVERITY_ORDER = new Map([["high", 0], ["medium", 1], ["low", 2]]);
const OUTPUT_TRUNCATION_BYTES = 96_000;

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function asJsonObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}

export function buildModel(config) {
  if (config.offline) {
    return new EchoModelProvider();
  }
  return chatCompletionsModel({
    id: "night-model",
    baseUrl: config.modelBaseUrl,
    model: config.modelId,
    apiKey: config.modelApiKey
  });
}

/** Deterministic ranking: severity first, then safeToFix, then id for stability. */
export function rankFindings(findings) {
  return [...findings]
    .filter((finding) => finding !== null && typeof finding === "object")
    .sort((a, b) => {
      const severityGap = (SEVERITY_ORDER.get(a.severity) ?? 9) - (SEVERITY_ORDER.get(b.severity) ?? 9);
      if (severityGap !== 0) {
        return severityGap;
      }
      if (a.safeToFix !== b.safeToFix) {
        return a.safeToFix ? -1 : 1;
      }
      return String(a.id).localeCompare(String(b.id));
    });
}

/**
 * Extract the first JSON value from agent text. Echo replies and chatty models
 * both wrap JSON in prose, so a bracket/brace scan is more robust than a bare
 * JSON.parse.
 */
export function parseAgentJson(text) {
  const raw = typeof text === "string" ? text : null;
  if (raw === null) {
    return null;
  }
  for (const [open, close] of [["[", "]"], ["{", "}"]]) {
    let depth = 0;
    let start = -1;
    for (let index = 0; index < raw.length; index += 1) {
      const char = raw[index];
      if (char === open) {
        if (depth === 0) {
          start = index;
        }
        depth += 1;
      } else if (char === close) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          try {
            const parsed = JSON.parse(raw.slice(start, index + 1));
            if (parsed !== null) {
              return parsed;
            }
          } catch {
            // A truncated or embedded fragment: keep scanning.
          }
          start = -1;
        }
      }
    }
  }
  try {
    const whole = JSON.parse(raw);
    if (whole !== null) {
      return whole;
    }
  } catch {
    // Not JSON at all: the caller falls back to deterministic ranking.
  }
  return null;
}

function deterministicCases(findings) {
  return rankFindings(findings).map((finding) => ({
    id: finding.id,
    verdict: finding.safeToFix ? "convicted" : "needs-human",
    safeToFix: finding.safeToFix === true,
    finding
  }));
}

function normalizeCases(parsed, findings, log, fallbackReason) {
  if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(asJsonObject)) {
    const usable = parsed
      .map((entry) => ({
        id: typeof entry.id === "string" ? entry.id : "",
        verdict: entry.verdict === "convicted" || entry.verdict === "acquitted" || entry.verdict === "needs-human"
          ? entry.verdict
          : "needs-human",
        safeToFix: entry.safeToFix === true,
        finding: asJsonObject(entry.finding) ?? null
      }))
      .filter((entry) => entry.id !== "" && entry.finding !== null);
    if (usable.length > 0) {
      return usable;
    }
    log("agent-json-fallback", {
      agent: "prosecutor",
      reason: "agent reply parsed but held no usable cases"
    });
    return deterministicCases(findings);
  }
  log("agent-json-fallback", {
    agent: "prosecutor",
    reason: fallbackReason ?? "agent reply was not a JSON array of cases"
  });
  return deterministicCases(findings);
}

function normalizeVerdicts(parsed, fix, verification, log, fallbackReason) {
  if (Array.isArray(parsed) && parsed.every(asJsonObject)) {
    return parsed.map((entry) => ({
      caseId: typeof entry.caseId === "string" ? entry.caseId : "",
      verdict: typeof entry.verdict === "string" ? entry.verdict : "unknown",
      rationale: typeof entry.rationale === "string" ? entry.rationale : ""
    })).filter((entry) => entry.caseId !== "");
  }
  log("agent-json-fallback", {
    agent: "judge",
    reason: fallbackReason ?? "agent reply was not a JSON array of verdicts"
  });
  return [];
}

function stepOutput(steps, nodeId) {
  const record = steps.find((step) => step.nodeId === nodeId && step.status === "succeeded");
  if (record === undefined) {
    return null;
  }
  const output = asJsonObject(record.output);
  // Omega wraps tool results as { id, name, ok, content }; unwrap one level.
  return asJsonObject(output?.content) ?? output;
}

function lastLines(text, limit = TIRION_MAX_OUTPUT_LINES) {
  const lines = String(text ?? "").split(/\r?\n/).filter((line) => line.trim() !== "");
  return lines.slice(-limit);
}

function summaryOfCase(finding) {
  const safe = asJsonObject(finding);
  if (safe === null) {
    return "fix the reported finding";
  }
  const parts = [safe.title ?? safe.id ?? "finding"];
  if (typeof safe.fixHint === "string" && safe.fixHint !== "") {
    parts.push(safe.fixHint);
  }
  return parts.join(". ");
}

function summaryOfRun(output) {
  const record = asJsonObject(output) ?? {};
  return {
    exitCode: typeof record.exitCode === "number" ? record.exitCode : null,
    branch: typeof record.branch === "string" ? record.branch : null,
    status: typeof record.status === "string" ? record.status : "unknown",
    alreadyExists: record.alreadyExists === true,
    reason: typeof record.reason === "string" ? record.reason : null,
    target: typeof record.target === "string" ? record.target : null,
    lastLines: Array.isArray(record.lastLines) ? record.lastLines.map((line) => String(line)) : []
  };
}

function makeTools({ config, log, branchSeen, runsDir, runId }) {
  const state = { findings: [] };
  const collectEvidenceTool = tool({
    name: "collect_evidence",
    description: "Collect all findings about the target repository for this cycle.",
    annotations: { readOnly: true },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const findings = await collectEvidence(config, log);
      state.findings = findings;
      try {
        writeFileSync(path.join(runsDir, `${runId}.findings.json`), JSON.stringify(findings));
      } catch { /* findings persistence is best effort */ }
      return { findings };
    }
  });

  const applyFixTool = tool({
    name: "apply_fix",
    description: "Hand one convicted safe case to a headless Tirion fixer on branch night-court/<case-id>.",
    inputSchema: {
      type: "object",
      properties: {
        caseId: { type: "string", description: "The id of the convicted case; also the branch name suffix." },
        instruction: { type: "string", description: "What the fixer should do." }
      },
      required: [],
      additionalProperties: false
    },
    execute: async (args = {}) => {
      let { caseId, instruction } = args ?? {};
      if (typeof caseId !== "string" || caseId.trim() === "") {
        if (state.findings.length === 0) {
          // Resumed after a crash: scout did not re-run, reload its evidence.
          try {
            state.findings = JSON.parse(readFileSync(path.join(runsDir, `${runId}.findings.json`), "utf8"));
          } catch { /* no saved evidence; fall through to no-op */ }
        }
        const top = rankFindings(state.findings).find((f) => {
          if (f.safeToFix !== true) return false;
          try {
            const existing = execFileSync("git", ["branch", "--list", `night-court/${f.id}`], {
              cwd: path.resolve(config.targetDir), encoding: "utf8", timeout: 30_000
            });
            return existing.trim() === "";
          } catch { return true; }
        });
        if (!top) {
          return { status: "no-op", reason: "no convicted safe case to fix", alreadyExists: false };
        }
        caseId = top.id;
        instruction = summaryOfCase(top);
        log("fixer-case-selected", { caseId, kind: top.kind, severity: top.severity });
      }
      if (branchSeen.has(caseId)) {
        return {
          status: "fix-already-applied",
          reason: "apply_fix already ran for this case id in this cycle",
          caseId,
          alreadyExists: true
        };
      }
      branchSeen.add(caseId);
      const targetDir = path.resolve(config.targetDir);
      let repoRoot = targetDir;
      try {
        const top = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
          cwd: targetDir, timeout: 30_000, maxBuffer: 1024 * 1024
        });
        repoRoot = top.stdout.trim() || targetDir;
      } catch {
        return {
          status: "fix-failed",
          reason: `target ${config.targetDir} is not inside a git repository; no branch was created`,
          caseId,
          alreadyExists: false
        };
      }
      const branch = `night-court/${caseId}`;
      let originalBranch = "main";
      try {
        const current = await execFileAsync("git", ["branch", "--show-current"], {
          cwd: repoRoot, timeout: 30_000, maxBuffer: 1024 * 1024
        });
        originalBranch = current.stdout.trim() || "main";
      } catch { /* keep main */ }
      const backToOriginal = async () => {
        try {
          await execFileAsync("git", ["checkout", originalBranch], {
            cwd: repoRoot, timeout: 30_000, maxBuffer: 1024 * 1024
          });
        } catch { /* branch restore is best effort; fix branch still exists */ }
      };
      try {
        const before = await execFileAsync("git", ["branch", "--list", branch], {
          cwd: repoRoot,
          timeout: 30_000,
          maxBuffer: 1024 * 1024
        });
        if (before.stdout.trim() !== "") {
          return {
            status: "fix-already-applied",
            reason: `branch ${branch} already exists; nothing to hand off`,
            caseId,
            branch,
            alreadyExists: true
          };
        }
        await execFileAsync("git", ["checkout", "-b", branch], {
          cwd: repoRoot,
          timeout: 30_000,
          maxBuffer: 1024 * 1024
        });
      } catch (error) {
        return {
          status: "fix-failed",
          reason: `git branch setup failed: ${errorMessage(error)}`,
          caseId,
          branch,
          alreadyExists: false
        };
      }
      try {
        const { stdout, stderr } = await execFileAsync(config.tirionBin, [
          "--mode", "build",
          "--access", "workspace",
          "--allow-network",
          "--prompt-permission-mode", "auto-approve-ask",
          "--prompt", `Fix Night Court case ${caseId}: ${instruction}`
        ], {
          cwd: targetDir,
          timeout: TIRION_TIMEOUT_MS,
          maxBuffer: 16 * 1024 * 1024
        });
        const summary = String(stdout ?? "").trim();
        const details = String(stderr ?? "").trim();
        await backToOriginal();
        return {
          status: "fix-applied",
          caseId,
          branch,
          alreadyExists: false,
          target: config.targetDir,
          exitCode: 0,
          lastLines: lastLines(`${summary}\n${details}`)
        };
      } catch (error) {
        const record = asJsonObject(error) ?? {};
        await backToOriginal();
        return {
          status: "fix-failed",
          reason: `tirion hand-off failed: ${errorMessage(error)}`,
          caseId,
          branch,
          alreadyExists: false,
          target: config.targetDir,
          exitCode: typeof record.code === "number" ? record.code : null,
          lastLines: lastLines(`${record.stdout ?? ""}\n${record.stderr ?? ""}`)
        };
      }
    }
  });

  const verifyFixTool = tool({
    name: "verify_fix",
    description: "Rerun the target tests once and read the Sonar quality gate when configured.",
    annotations: { readOnly: true },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const targetDir = path.resolve(config.targetDir);
      let tests = { status: "not-configured" };
      try {
        const { stdout } = await execFileAsync(process.execPath, ["--test"], {
          cwd: targetDir,
          timeout: 120_000,
          maxBuffer: 16 * 1024 * 1024
        });
        tests = { status: "passed", lastLines: lastLines(stdout) };
      } catch (error) {
        const record = asJsonObject(error) ?? {};
        tests = {
          status: "failed",
          exitCode: typeof record.code === "number" ? record.code : null,
          lastLines: lastLines(`${record.stdout ?? ""}\n${record.stderr ?? ""}`)
        };
      }
      if (config.sonarProject === "") {
        return { tests, gate: "not-configured" };
      }
      const url = `https://sonarcloud.io/api/qualitygates/project_status?projectKey=${encodeURIComponent(config.sonarProject)}`;
      try {
        const response = await fetch(url, {
          headers: config.sonarToken === "" ? {} : { Authorization: `Bearer ${config.sonarToken}` },
          signal: AbortSignal.timeout(SONAR_GATE_TIMEOUT_MS)
        });
        if (!response.ok) {
          return { tests, gate: `http-${response.status}` };
        }
        const payload = await response.json();
        const projectStatus = asJsonObject(asJsonObject(payload)?.projectStatus);
        const status = typeof projectStatus?.status === "string" ? projectStatus.status : "unknown";
        return { tests, gate: status };
      } catch (error) {
        return { tests, gate: "unavailable", reason: errorMessage(error) };
      }
    }
  });

  return { collectEvidenceTool, applyFixTool, verifyFixTool };
}

function buildCrewWorkflow({ modelId }) {
  const prosecutor = {
    id: "prosecutor",
    name: "Prosecutor",
    instructions: "You are the Night Court prosecutor. Given the evidence findings, rank them into cases. "
      + "For each case, output a strict JSON array (and nothing else) of objects with fields: "
      + "id (the finding id), verdict ('convicted' | 'acquitted' | 'needs-human'), safeToFix (boolean), finding (the finding object). "
      + "Convict only when the evidence is concrete and safeToFix is true; otherwise acquit or ask for a human. "
      + "Never fabricate findings that are not in the evidence.",
    model: modelId,
    tools: [],
    outputTruncation: OUTPUT_TRUNCATION_BYTES
  };

  const judge = {
    id: "judge",
    name: "Judge",
    instructions: "You are the Night Court judge. Given the cases, the fix result and the verification, "
      + "write the verdicts as a strict JSON array (and nothing else) of objects with fields: "
      + "caseId (string), verdict (string), rationale (string). Be honest about failures: when the fix "
      + "failed or verification failed, say so in the rationale instead of claiming success.",
    model: modelId,
    tools: [],
    outputTruncation: OUTPUT_TRUNCATION_BYTES
  };

  const workflow = defineWorkflow({
    name: "Night Court cycle",
    description: "Scout collects evidence, Prosecutor files cases, Fixer applies the top convicted safe case, Verifier re-checks, Judge writes verdicts.",
    steps: [
      inputStep("input"),
      toolStep("scout", "collect_evidence", { arguments: {} }),
      agentStep("prosecutor", prosecutor, {
        input: "Evidence findings for this cycle: {{nodes.scout.content.findings}}"
      }),
      toolStep("fixer", "apply_fix", { arguments: {} }),
      toolStep("verifier", "verify_fix", { arguments: {} }),
      agentStep("judge", judge, {
        input: "Cases: {{nodes.prosecutor.content}} Fix result: {{nodes.fixer.content}} Verification: {{nodes.verifier.content}}"
      }),
      outputStep("final", { inputFrom: "nodes.judge.content" })
    ]
  });
  return { workflow: workflow.workflow, agents: [prosecutor, judge], prosecutor, judge };
}

async function executeCycle({ config, runId, log, checkpointFile, resume = false }) {
  const runsDir = path.dirname(checkpointFile);
  mkdirSync(runsDir, { recursive: true });
  const branchSeen = new Set();
  const model = buildModel(config);
  const providers = new ProviderRegistry();
  providers.register(model);
  const tools = makeTools({ config, log, branchSeen, runsDir, runId });
  const toolRegistry = new ToolRegistry({ validateInput: true });
  toolRegistry.register(tools.collectEvidenceTool);
  toolRegistry.register(tools.applyFixTool);
  toolRegistry.register(tools.verifyFixTool);
  const runtime = new OmegaRuntime({ providers, tools: toolRegistry });
  const crew = buildCrewWorkflow({ modelId: model.id });
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: crew.agents,
    onEvent: async (event) => {
      if (event.kind !== "workflow.checkpointed") {
        return;
      }
      const checkpoint = event.checkpoint;
      if (checkpoint === undefined) {
        return;
      }
      const payload = JSON.stringify({
        workflowId: event.workflowId,
        workflowRunId: event.workflowRunId,
        traceId: event.traceId,
        checkpoint
      });
      const tmp = `${checkpointFile}.tmp`;
      writeFileSync(tmp, `${payload}\n`);
      renameSync(tmp, checkpointFile);
      log("checkpoint saved", {
        runId,
        phase: checkpoint.phase,
        superstep: checkpoint.superstep,
        completed: checkpoint.completedNodeIds.length,
        next: checkpoint.nextNodeIds.join(",")
      });
      if (process.env.PAUSE_FOR_DRILL === "1" && checkpoint.completedNodeIds.includes("scout")) {
        log("drill_pause", {
          runId,
          note: "pull-the-plug drill: kill -9 now; resume continues from this checkpoint"
        });
        await new Promise((resolve) => {
          setTimeout(resolve, 30_000);
        });
      }
    }
  });

  const workflowInput = { runId, targetDir: config.targetDir, offline: config.offline === true };
  const runOptions = { input: workflowInput, sessionId: `night-court-${runId}` };
  let result;
  if (resume) {
    const checkpoint = JSON.parse(readFileSync(checkpointFile, "utf8")).checkpoint;
    result = await runner.resume(crew.workflow, runOptions, { checkpoint });
  } else {
    result = await runner.run(crew.workflow, runOptions);
  }

  const steps = result.steps ?? [];
  const scout = stepOutput(steps, "scout");
  const fixer = stepOutput(steps, "fixer");
  const verifier = stepOutput(steps, "verifier");
  const prosecutorStep = steps.find((step) => step.nodeId === "prosecutor" && step.status === "succeeded");
  const judgeStep = steps.find((step) => step.nodeId === "judge" && step.status === "succeeded");

  const rawFindings = Array.isArray(scout?.findings) ? scout.findings.filter(asJsonObject) : [];
  const findings = rawFindings;
  const prosecutorReply = typeof prosecutorStep?.output?.content === "string" ? prosecutorStep.output.content : null;
  const parsedCases = parseAgentJson(prosecutorReply);
  const cases = normalizeCases(parsedCases, findings, log,
    prosecutorReply === null ? "prosecutor step produced no text output" : undefined);
  const convicted = cases.filter((entry) => entry.verdict === "convicted" && entry.safeToFix);

  const fix = fixer === null ? { status: "no-op", reason: "fixer step did not run" } : summaryOfRun(fixer);
  const fixStatus = fix.status;
  if (fixStatus !== "fix-applied") {
    if (convicted.length === 0 && fixStatus !== "fix-failed" && fixStatus !== "fix-already-applied") {
      fix.reason = "no convicted safe case to fix";
    }
  }

  const judgeReply = typeof judgeStep?.output?.content === "string" ? judgeStep.output.content : null;
  const parsedVerdicts = parseAgentJson(judgeReply);
  const verdicts = normalizeVerdicts(parsedVerdicts, fix, verifier, log,
    judgeReply === null ? "judge step produced no text output" : undefined);

  return {
    findings,
    cases,
    fix,
    verification: verifier ?? { tests: { status: "not-run" }, gate: "not-run" },
    verdicts,
    agentStepFailed: steps.some((step) => step.kind === "agent" && step.status === "failed")
  };
}

/**
 * One cycle, resilient to a dead model provider: if a live agent step fails
 * (rate limit, provider down), rerun the cycle offline with deterministic
 * ranking and say so in the log. Evidence and fix idempotency make the rerun
 * safe: an existing fix branch is never re-fixed.
 */
export async function runCycle(options) {
  const result = await executeCycle(options);
  if (!result.agentStepFailed || options.config.offline || options.resume) {
    return result;
  }
  options.log("model-fallback-offline", {
    runId: options.runId,
    reason: "live agent step failed; rerunning cycle with deterministic offline ranking"
  });
  const offlineResult = await executeCycle({
    ...options,
    config: { ...options.config, offline: true }
  });
  // Keep the first run's fix outcome if the rerun had nothing left to fix
  // (branches from the first attempt already exist).
  const fix = offlineResult.fix?.status === "no-op" && result.fix?.status !== "no-op"
    ? result.fix
    : offlineResult.fix;
  return { ...offlineResult, fix, modelFallback: true };
}
