# Night Court — Morning Verdict

Run `drill-run` · target `/tmp/nc-drill/sample-service` · 2026-12-21T07:07:21.446Z → 2026-12-21T07:07:21.884Z (0 min)

Your repo stood trial overnight. Nothing was merged to main; every fix sits on its own branch for your review.

## Verdict sheet

| Case | Charge | Evidence | Verdict | Action | Branch |
|---|---|---|---|---|---|
| flaky-test-npm-test | Target test suite is flaky | run 1:fail run 2:pass | convicted | Queued for a later cycle | - |
| docs-drift-readme-npm-run-start | README references missing script "start" | npm run start | convicted | Queued for a later cycle | - |

## Court record

- Findings collected: 2
- Fix status: no-op
- Verification tests: passed
- SonarQube quality gate: not-configured

## What went wrong

- Offline mode: no model key was configured, so prosecutor/judge used deterministic ranking instead of model reasoning.
- SonarQube gate was not configured for this run, so no gate verdict is claimed.

## For the human

1. Review each `night-court/*` branch diff; merge only what you would have written yourself.
2. Cases marked needs-human are real but not safe to auto-fix; they are yours.
3. If a flaky test was convicted, check the quarantine/fix before trusting CI again.
