import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const SECRET_KEY_PATTERN = /api[-_]?key|token|secret|password|authorization|credential/i;
const REDACTED = "[redacted]";
const TRUNCATED = "[truncated]";
const MAX_VALUE_LENGTH = 120;
const MAX_DEPTH = 3;

function redact(value, depth) {
  if (depth > MAX_DEPTH) {
    return TRUNCATED;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    const safe = {};
    for (const [key, item] of Object.entries(value)) {
      safe[key] = SECRET_KEY_PATTERN.test(key) ? REDACTED : redact(item, depth + 1);
    }
    return safe;
  }
  return value;
}

function normalizeData(data) {
  if (data !== null && typeof data === "object" && !Array.isArray(data)) {
    return data;
  }
  return { value: data };
}

function shortText(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
  if (text.length > MAX_VALUE_LENGTH) {
    return `${text.slice(0, MAX_VALUE_LENGTH - 3)}...`;
  }
  return text;
}

function humanLine(entry) {
  const fields = Object.keys(entry)
    .filter((key) => key !== "ts" && key !== "event")
    .map((key) => `${key}=${shortText(entry[key])}`)
    .join(" ");
  const suffix = fields === "" ? "" : ` ${fields}`;
  return `[${entry.ts}] ${entry.event}${suffix}`;
}

function appendJsonl(file, entry) {
  if (typeof file !== "string" || file === "") {
    return;
  }
  try {
    appendFileSync(file, `${JSON.stringify(entry)}\n`);
  } catch {
    // Best effort only: a broken log sink must not stop the shift.
  }
}

export function createLogger(file) {
  try {
    if (typeof file === "string" && file !== "") {
      mkdirSync(path.dirname(file), { recursive: true });
    }
  } catch {
    // Without the directory, file logging is skipped and stdout keeps working.
  }
  return {
    log(event, data = {}) {
      const entry = { ts: new Date().toISOString(), event, ...redact(normalizeData(data), 0) };
      appendJsonl(file, entry);
      process.stdout.write(`${humanLine(entry)}\n`);
    }
  };
}
