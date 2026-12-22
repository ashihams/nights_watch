# Contributing to Nights Watch

Thanks for helping build **Nights Watch** — a runtime resilience system for AI agents that uses its own run history as a control plane.

## Build order

Follow `CURSOR_GUIDE.md` phases in order. Do not skip a phase checkpoint.

| Phase | Focus |
|---|---|
| 0 | Scaffold + optional OTel export |
| 1 | Plan + n8n Executor |
| 2 | Checkpoint Manager |
| 3 | Policy Engine |
| 4 | Explanation Layer |
| 5 | Recovery Engine |
| 6 | Dashboard |
| 7 | Nice-to-haves |
| 8 | Demo prep |

## Local setup

1. Copy `.env.example` → `.env` (all values are optional for local work).
2. Backend:

```bash
cd backend
npm install
npm run typecheck
npm test
npm run dev
```

Optional: set `OTEL_EXPORTER_OTLP_ENDPOINT` to any OTLP HTTP collector and run `npm run otel:test` to confirm export.

3. Dashboard:

```bash
cd dashboard
npm install
npm run typecheck
npm run dev
```

## Pull requests

- Prefer small, phase-aligned PRs (see `CURSOR_GUIDE.md` §8).
- Use the PR template.
- CI must pass (backend typecheck + tests, dashboard typecheck + build).
- Never commit `.env`, API keys, or local data (`data/`, `*.sqlite`).

## Terminology lock

Use the exact names from the guide in code and UI: `Supervisor`, `PolicyEngine`, `Checkpoint`, `RecoveryEngine`, `ExplanationLayer`, etc.
