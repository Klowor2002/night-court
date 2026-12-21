/**
 * Night Court CLI.
 *   node src/shift.mjs start <run-id> [targetDir]   one cycle now
 *   node src/shift.mjs resume <run-id>              resume from checkpoint
 *   node src/shift.mjs overnight                    cycles for SHIFT_HOURS
 *   node src/shift.mjs report <run-id>              regenerate morning report
 *
 * Overnight state lives in runs/shift-state.json: if the process is killed
 * mid-shift, starting `overnight` again continues the same shift instead of
 * starting over. Each cycle also checkpoints inside Omega, so a kill -9
 * mid-cycle resumes without repeating completed nodes.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";
import { runCycle } from "./crew.mjs";
import { createLogger } from "./logger.mjs";
import { writeMorningReport } from "./report.mjs";

function readJson(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

export async function runOneCycle(config, runId, { resume = false } = {}) {
  const startedAt = new Date().toISOString();
  const logger = createLogger(path.join(config.runsDir, `${runId}.jsonl`));
  const log = (event, data) => logger.log(event, data);
  log(resume ? "cycle-resume" : "cycle-start", {
    runId, targetDir: config.targetDir, offline: config.offline
  });
  const result = await runCycle({
    config,
    runId,
    log,
    checkpointFile: path.join(config.runsDir, `${runId}.checkpoint.json`),
    resume
  });
  const endedAt = new Date().toISOString();
  const full = { runId, startedAt, endedAt, targetDir: config.targetDir, offline: config.offline, ...result };
  writeJson(path.join(config.runsDir, `${runId}.result.json`), full);
  const reportFile = writeMorningReport(config.runsDir, runId, full, {
    startedAt, endedAt, targetDir: config.targetDir, offline: config.offline
  });
  log("cycle-complete", {
    runId,
    findings: full.findings.length,
    convicted: full.cases.filter((c) => c.verdict === "convicted").length,
    fixStatus: full.fix?.status ?? "unknown",
    reportFile
  });
  return full;
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function overnight(config) {
  const stateFile = path.join(config.runsDir, "shift-state.json");
  const summaryFile = path.join(config.runsDir, "shift-summary.json");
  const existing = readJson(stateFile);
  const now = Date.now();
  let state;
  if (existing && Date.parse(existing.endsAt) > now) {
    state = existing;
    process.stdout.write(`continuing unfinished shift started ${state.startedAt}, ends ${state.endsAt}\n`);
  } else {
    state = {
      startedAt: new Date(now).toISOString(),
      endsAt: new Date(now + config.hours * 3600_000).toISOString(),
      cycles: []
    };
    writeJson(stateFile, state);
  }
  let stopping = false;
  const onSignal = () => { stopping = true; };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  while (!stopping && Date.now() < Date.parse(state.endsAt)) {
    const runId = `shift-${stamp()}`;
    try {
      const result = await runOneCycle(config, runId);
      state.cycles.push({
        runId,
        startedAt: result.startedAt,
        endedAt: result.endedAt,
        findings: result.findings.length,
        convicted: result.cases.filter((c) => c.verdict === "convicted").length,
        fixStatus: result.fix?.status ?? "unknown"
      });
    } catch (error) {
      state.cycles.push({
        runId, startedAt: new Date().toISOString(), endedAt: new Date().toISOString(),
        findings: 0, convicted: 0, fixStatus: `cycle-error: ${error instanceof Error ? error.message : String(error)}`
      });
    }
    writeJson(stateFile, state);
    writeJson(summaryFile, { ...state, endedAt: new Date().toISOString() });
    const remaining = Date.parse(state.endsAt) - Date.now();
    if (stopping || remaining <= 0) {
      break;
    }
    const waitMs = Math.min(config.cycleMinutes * 60_000, remaining);
    process.stdout.write(`heartbeat: cycle done, next in ${Math.round(waitMs / 60000)} min, shift ends ${state.endsAt}\n`);
    await sleep(waitMs);
  }
  const summary = { ...state, endedAt: new Date().toISOString(), stoppedEarly: stopping };
  writeJson(summaryFile, summary);
  process.stdout.write(`shift complete: ${state.cycles.length} cycle(s), ${state.startedAt} -> ${summary.endedAt}\n`);
  return summary;
}

async function main(argv) {
  const [command, arg, target] = argv;
  const config = loadConfig();
  if (target) {
    config.targetDir = target;
  }
  if (command === "start" || command === "resume") {
    if (!arg) {
      throw new Error(`usage: shift.mjs ${command} <run-id> [targetDir]`);
    }
    const result = await runOneCycle(config, arg, { resume: command === "resume" });
    process.stdout.write(`run ${arg}: ${result.findings.length} finding(s), fix ${result.fix?.status}, report runs/${arg}.md\n`);
    return;
  }
  if (command === "overnight") {
    await overnight(config);
    return;
  }
  if (command === "report") {
    const file = path.join(config.runsDir, `${arg}.result.json`);
    if (!arg || !existsSync(file)) {
      throw new Error(`no result found for run ${arg ?? "(missing)"}`);
    }
    const result = readJson(file);
    const out = writeMorningReport(config.runsDir, arg, result, {
      startedAt: result.startedAt, endedAt: result.endedAt,
      targetDir: result.targetDir, offline: result.offline
    });
    process.stdout.write(`report written: ${out}\n`);
    return;
  }
  process.stdout.write("usage: shift.mjs start|resume <run-id> [targetDir] | overnight | report <run-id>\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`night-court: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
