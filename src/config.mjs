/**
 * Shift configuration for Night Court.
 *
 * Reads from `env` (defaults to process.env):
 * TARGET_DIR, CYCLE_MINUTES, SHIFT_HOURS, MODEL_BASE_URL, MODEL_ID,
 * MODEL_API_KEY, SONAR_TOKEN, SONAR_PROJECT, SONAR_ORG, TIRION_BIN,
 * RUNS_DIR, FLAKY_RERUNS.
 *
 * The returned object holds secrets (modelApiKey, sonarToken). Never log it
 * field by field; pass it through the redacting logger or mask the secrets.
 */

const DEFAULTS = {
  targetDir: "sample-service",
  cycleMinutes: 25,
  hours: 6.5,
  modelBaseUrl: "https://openrouter.ai/api/v1",
  modelId: "z-ai/glm-5.3:free",
  tirionBin: "tirion",
  runsDir: "runs",
  flakyReruns: 5
};

function optionalString(env, key, fallback) {
  const value = env[key];
  return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

function optionalNumber(env, key, fallback) {
  const raw = env[key];
  if (typeof raw !== "string" || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function loadConfig(env = process.env) {
  const modelApiKey = optionalString(env, "MODEL_API_KEY", "");
  return {
    targetDir: optionalString(env, "TARGET_DIR", DEFAULTS.targetDir),
    cycleMinutes: optionalNumber(env, "CYCLE_MINUTES", DEFAULTS.cycleMinutes),
    hours: optionalNumber(env, "SHIFT_HOURS", DEFAULTS.hours),
    modelBaseUrl: optionalString(env, "MODEL_BASE_URL", DEFAULTS.modelBaseUrl),
    modelId: optionalString(env, "MODEL_ID", DEFAULTS.modelId),
    modelApiKey,
    sonarToken: optionalString(env, "SONAR_TOKEN", ""),
    sonarProject: optionalString(env, "SONAR_PROJECT", ""),
    sonarOrg: optionalString(env, "SONAR_ORG", ""),
    tirionBin: optionalString(env, "TIRION_BIN", DEFAULTS.tirionBin),
    runsDir: optionalString(env, "RUNS_DIR", DEFAULTS.runsDir),
    flakyReruns: optionalNumber(env, "FLAKY_RERUNS", DEFAULTS.flakyReruns),
    offline: modelApiKey === ""
  };
}
