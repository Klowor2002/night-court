# Night Court

**The repo that stands trial overnight.**

An agent crew puts your repository on trial while the team sleeps: Scout collects
evidence, Prosecutor files ranked cases, Fixer hands only convicted safe fixes to
**Tirion** on a branch, and Judge reruns the tests, checks the **SonarQube** quality
gate, and leaves a morning verdict report. Nothing merges to main without a human.

Built for the **WeMakeDevs Night Shift hackathon** (Dec 17–23, 2026):
build it with Tirion, run it on **Omega**, wake up to code that's checked.

## The chore

Every team has the same night jobs nobody wants: flaky tests that pass on retry,
README commands that no longer exist, TODO debt, dependency rot, Sonar issues
nobody triages. The hard part is not running a script at 3 AM — it is trusting
what it did while nobody was watching. Night Court's answer is a court record:
evidence, verdict, branch, gate status, and an honest list of what went wrong.

## The crew

| Agent | Role | How |
|---|---|---|
| Scout | Collects evidence | Omega tool step: flaky-test reruns, README/scripts drift, TODO debt, `npm audit`, SonarQube issues API |
| Prosecutor | Files ranked cases | Omega agent; convicts only concrete, safe-to-fix findings |
| Fixer | Applies convicted fixes | Omega tool step that hands the case to `tirion --prompt` headless on branch `night-court/<case-id>` — the crew never edits target code itself |
| Judge | Verifies + verdict | Omega agent + verifier tool: reruns tests, reads SonarQube gate, writes the morning report |

## How a night works

```mermaid
flowchart LR
  A[Scout: evidence] --> B[Prosecutor: cases]
  B --> C[Fixer: tirion --prompt on branch]
  C --> D[Verifier: tests + Sonar gate]
  D --> E[Judge: morning verdict]
  E --> F[Human merges or rejects]
```

Each cycle is an Omega workflow checkpointed after every step
(`workflow.checkpointed` → tmp file + rename). Kill the process mid-cycle and
`resume` continues from the last checkpoint without repeating completed nodes.
Fixes are idempotent: a case id maps to one branch, and an existing branch is
never re-fixed. The overnight loop keeps `runs/shift-state.json`, so a restarted
process continues the same shift instead of starting over.

## Quickstart

Requires Node.js 22.18+ and Git. Tirion is needed for real fixes
(`curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`);
without it the crew still runs and honestly reports the failed hand-off.

```bash
npm install
cp .env.example .env   # optional: model + Sonar settings
npm run demo           # one cycle against the bundled sample-service
cat runs/demo-run.md   # the morning verdict
npm start              # the full overnight shift (SHIFT_HOURS, default 6.5)
npm run dashboard      # regenerate dashboard.html from runs/
```

The bundled `sample-service/` is the demo defendant: clean code, one genuinely
flaky timing test, and a README that documents a renamed script. Point
`TARGET_DIR` at any Node repo to put it on trial instead.

## Configuration

| Env | Default | Meaning |
|---|---|---|
| `TARGET_DIR` | `sample-service` | Repo under trial |
| `CYCLE_MINUTES` | `25` | Minutes between overnight cycles |
| `SHIFT_HOURS` | `6.5` | Total shift length |
| `FLAKY_RERUNS` | `5` | Test reruns per cycle for flaky detection |
| `MODEL_BASE_URL` / `MODEL_ID` / `MODEL_API_KEY` | OpenRouter / `z-ai/glm-5.3:free` / — | OpenAI-compatible model for prosecutor/judge; unset key = offline deterministic mode (stated in the report) |
| `SONAR_TOKEN` / `SONAR_PROJECT` / `SONAR_ORG` | — | SonarQube Cloud issues + gate checks |
| `TIRION_BIN` | `tirion` | Tirion executable the Fixer calls |
| `RUNS_DIR` | `runs` | Logs, checkpoints, results, reports |

## Pull-the-plug drill

```bash
PAUSE_FOR_DRILL=1 node src/shift.mjs start drill-run
# wait for "drill_pause" in the log, then kill -9 the process
node src/shift.mjs resume drill-run
cat runs/drill-run.jsonl   # completed nodes are skipped; work continues
```

## Morning report & dashboard

Every cycle writes `runs/<run-id>.md` (verdict sheet, court record, what went
wrong, human next actions), `runs/<run-id>.jsonl` (timestamped log),
`runs/<run-id>.result.json`, and a checkpoint file. `dashboard.html` renders the
same data as a designed verdict sheet for the demo and the morning read.

## Trust model

- No auto-merge, ever. Fixes land on `night-court/*` branches for human review.
- The crew never edits target code directly; every change goes through Tirion.
- Idempotent case ids and branches; a restart never repeats a finished fix.
- Honest logs: offline mode, skipped collectors, failed hand-offs and red gates
  are stated in the report, never hidden.
- Secrets are redacted from logs and never committed.

## Tools used

- **Tirion** (Sonar) — main build tool for this project and the only fixer the
  crew calls at runtime (`tirion --prompt` headless).
- **Omega** (Future AGI) — agent runtime: workflow, checkpoints, resume.
- **SonarQube Cloud** — quality gate on `main`, issues/gate API at runtime.
- Other AI tools, honestly: Muse Spark assisted with orchestration, review and
  parts of the CLI/report/dashboard code after the Tirion-built core; GLM models
  ran inside Tirion sessions. All code is in this repo and tested (`npm test`).

## License

MIT
