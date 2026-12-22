# Removing SigNoz from Nights Watch

Goal: Nights Watch runs fully without SigNoz while keeping the control loop intact —
score each step, explain violations, human approval, checkpoint, rollback, re-plan, resume.

Repo: [`ashihams/nights_watch`](https://github.com/ashihams/nights_watch). Each stage is its own PR,
stacked on the previous one:

`main` ← `import/nights-watch` (project as of `feature/phase-8-demo-prep` @ `d31782d`)
← `stage-0/audit` ← `stage-1/interfaces` ← … ← `stage-6/verification`.

This task overrides the SigNoz requirements in `README.md`, `PROJECT_OVERVIEW.md`,
`CURSOR_GUIDE.md` and `CONTRIBUTING.md`.

---

## 1. Audit — every SigNoz dependency

### Backend (`backend/src`)

| File | Dependency | Role today |
|---|---|---|
| `signoz/query-client.ts` | SigNoz Query API (`/api/v4|v3/query_range`), `SIGNOZ_QUERY_API_URL`, `SIGNOZ_API_KEY` | `fetchPriorPolicyContext(runId)` → prior `policy.score` values for the run (4 s timeout, degrades to empty) |
| `signoz/mcp-client.ts` | SigNoz MCP HTTP (`/mcp`, `signoz_search_traces`), `SIGNOZ_MCP_ENDPOINT`, `SIGNOZ_MCP_TOKEN` | `gatherMcpContext(runId)` → free-text trace context for the explanation prompt (12 s timeout) |
| `policy/index.ts` | imports `fetchPriorPolicyContext` | Adds `prior_elevated_context` (+5) when a prior score ≥ pause threshold; adds `signoz_query_degraded` trace row when unreachable; span attr `signoz.queried`, event `signoz.query.degraded` |
| `explanation/index.ts` | imports `gatherMcpContext` | MCP text goes into the LLM prompt and the deterministic fallback note; `mcpInvoked` / `mcpOk` in schema, span attrs, WS payload; event `signoz.mcp.degraded` |
| `config/index.ts` | `config.signoz.{queryApiUrl,apiKey,mcpEndpoint,mcpToken}`; `otel.endpoint` defaults to `http://localhost:4318` | Always points at SigNoz defaults |
| `otel/index.ts` | OTLP HTTP exporters → `OTEL_EXPORTER_OTLP_ENDPOINT` (SigNoz collector) | Always started, even when the endpoint is unset (falls back to `localhost:4318`) |
| `otel/send-test-span.ts` (`npm run otel:test`) | SigNoz UI instructions | Phase 0 "span visible in SigNoz" check |
| `otel/verify-spans-cli.ts` (`npm run spans:verify`) | WSL + `infra/signoz/verify-run-spans.sh` → SigNoz ClickHouse | Span verification per `run.id` |
| `executor/happy-path.ts` | prints `mcpInvoked/mcpOk` and the `spans:verify` hint | CLI output only |
| `supervisor/index.ts`, `api/ws-hub.ts` | `mcpInvoked` / `mcpOk` fields on feed/explanation events | Wire contract to the dashboard |
| `checkpoints/index.ts`, `checkpoints/store.ts`, `recovery/index.ts`, `planner/index.ts`, `types/checkpoint.ts` | Comments only ("emits correlated SigNoz spans", "never from SigNoz") | No runtime dependency — rollback already reads local SQLite |

No npm package is SigNoz-specific. The `@opentelemetry/*` packages stay (export becomes optional).

### Dashboard (`dashboard/src`)

| File | Dependency |
|---|---|
| `lib/types.ts` | `mcpInvoked` / `mcpOk` on explanation + feed types |
| `pages/DashboardPage.tsx` | "MCP ok / MCP degraded" badge on the explanation feed |
| `pages/LandingPage.tsx` | Copy: "SigNoz as a control plane", "Policy Engine queries SigNoz live", "spans into SigNoz" |

### Scripts, infra, config

| Path | Notes |
|---|---|
| `casting.yaml`, `casting.yaml.lock` | Foundry SigNoz casting (tracked) |
| `infra/signoz/` | 13 tracked helper scripts + `casting.yaml`; many untracked local diagnostics, `pours/`, Foundry binaries (git-ignored / untracked) |
| `pours/` (repo root) | Untracked Foundry output — local only |
| `scripts/verify-vps-deploy.sh` | Checks backend → SigNoz via `host.docker.internal`, and that SigNoz ports aren't public |
| `docker-compose.yml` | `OTEL_*` defaults to `host.docker.internal:4318`; `SIGNOZ_*` env; `extra_hosts` for SigNoz |
| `docker-compose.vps.yml` | Comment about not exposing SigNoz ports |
| `render.yaml` | `SIGNOZ_QUERY_API_URL`, `SIGNOZ_MCP_ENDPOINT` keys + comments |
| `.env.example` | `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`, `SIGNOZ_*` keys and comments |
| `.gitignore` | Foundry / `infra/signoz` ignore block |

### CI and GitHub

| Path | Notes |
|---|---|
| `.github/workflows/ci.yml` | No SigNoz dependency (typecheck/build/.env sanity only) |
| `.github/ISSUE_TEMPLATE/bug_report.md` | "SigNoz (Cloud / self-host)" environment field |
| `.github/ISSUE_TEMPLATE/config.yml` | "SigNoz docs" contact link |

### Docs

`README.md` (architecture, access rules, quick start via Foundry, "Verify in SigNoz UI", VPS section, references),
`PROJECT_OVERVIEW.md`, `CURSOR_GUIDE.md`, `CONTRIBUTING.md`, `demoscript.md` — all describe SigNoz as a required control-plane input.

---

## 2. Baseline (Stage 0)

Run on 2026-12-22 against `feature/phase-8-demo-prep` @ `d31782d`, backend via `tsx src/index.ts`,
no LLM key, **SigNoz not running** (Query API, MCP and OTLP all unreachable).

| Check | Result |
|---|---|
| `backend npm run typecheck` | pass |
| `dashboard npm run typecheck` | pass |
| `dashboard npm run build` | pass |
| `npm run happy-path` | `run-3df0be1e` → `completed`, recoveries 0, every step score 0, 5 checkpoints (`plan_generated`, `search_complete`, `option_selected`, `before_booking`, `pre_irreversible`) |
| `npm run happy-path:drift` | `run-61e5f51f` → `awaiting_approval` at score 40 (`budget_breach`, select $1,200) → CLI reject → rollback to `cp-1 search_complete` → re-select $189 → `completed`, recoveries 1, recovered true |
| Drift explanation | `mcpInvoked=true mcpOk=false source=deterministic_fallback`: "The agent planned to keep spend under $400, but step "select" used tool select_flight at $1200 (policy score 40). Rules fired: costUsd=1200 exceeds maxBudget=400." |
| Degradation cost | Every policy evaluation waits ~4 s for the Query API timeout; the explanation waits ~12 s for the MCP timeout |

Because SigNoz was down, `prior_elevated_context` never fired in the baseline.

---

## 3. Plan

Each stage ends with backend + dashboard typecheck, dashboard build, a commit, a push and a stop for review.

### Stage 1 — Interfaces (no behaviour change)

- `backend/src/history/` — `HistoryProvider` interface used by the Policy Engine:
  - `recordEvaluation(evaluation)` (no-op for SigNoz; spans already carry it)
  - `getPriorContext(runId) → { previousScores, cumulativeBudgetHint, available, error? }`
- `backend/src/explanation/context/` — `ContextProvider` interface used by the Explanation Layer:
  - `gather({ runId, plan, evaluation, report }) → { source, ok, text, error? }`
- `SignozHistoryProvider` wraps `fetchPriorPolicyContext`; `SignozContextProvider` wraps `gatherMcpContext`.
- Policy Engine and Explanation Layer take providers via a small module-level getter (default = SigNoz), so tests can swap them.
- Open a **draft** PR `stage-1/interfaces` → `stage-0/audit`.

### Stage 2 — Local history (SQLite)

- `SqliteHistoryProvider` on the existing `node:sqlite` DB: table `policy_evaluations(run_id, step_id, checkpoint_id, score, rule_trace_json, ts)` + index on `run_id`.
- Policy Engine calls `recordEvaluation` after scoring; prior context comes from the table.
- **Decision (agreed):** keep the `prior_elevated_context` rule but **don't let it change scores** — it is recorded in the rule trace with weight 0 (informational), so scores and actions match the Stage 0 baseline.
- Remove `signoz_query_degraded` (now `history_degraded`); `signoz.queried` span attr → `history.available`.
- `signoz/query-client.ts` and the Stage 1 SigNoz history wrapper are deleted here, since nothing calls them any more.
- Tests with `node:test` via `tsx` (no new dependencies): store round-trip, per-run isolation, prior-score context, uplift recorded but score unchanged. `npm test` script added.

### Stage 3 — Local explanation context

- `LocalContextProvider`: builds context from the plan (goal, budget, steps), recent steps for the run (from the history table + checkpoints), and the violated rules in the triggering evaluation.
- Works with no LLM key: deterministic fallback uses the local context (no MCP note).
- Wire contract: replace `mcpInvoked` / `mcpOk` with `contextSource` (`"local"`) / `contextOk` in backend, WS payloads, dashboard types and the feed badge ("context ok / degraded").
- The fallback's second sentence now carries the local context ("the plan expected … and the last checkpoint before this step is …"). The old MCP note was a third sentence and was always cut by the two-sentence limit.
- `signoz/mcp-client.ts` and the Stage 1 SigNoz context wrapper are deleted here (no longer used); `backend/src/signoz/` is gone.
- Tests: context contents, no-LLM explanation text, schema validation.

### Stage 4 — Telemetry

- `initOtel()` is a no-op (logs "OTel export disabled") when `OTEL_EXPORTER_OTLP_ENDPOINT` is unset; remove the `localhost:4318` default.
- Exporter failures never crash or block: spans/metrics helpers keep working against the no-op API provider; export errors are swallowed and logged once.
- `npm run spans:verify` (WSL ClickHouse) is removed; replaced by `npm run runs:inspect -- <runId>` that prints the local policy history + checkpoints. `npm run otel:test` stays as a generic OTLP smoke test (no SigNoz wording).
- Test: init with unset endpoint and with an unreachable endpoint; a span helper call and `shutdownOtel()` both resolve.
- Done: exporters use a 3 s timeout and `shutdownOtel()` waits at most 5 s. Export works with any OTLP HTTP collector, and `OTEL_EXPORTER_OTLP_HEADERS` / `OTEL_SERVICE_NAME` are unchanged. With export disabled, trace IDs are all zeros (nothing in the app reads them). `happy-path` no longer sleeps 2.5 s before flushing.

### Stage 5 — Cleanup and docs

- Delete `backend/src/signoz/`, `SignozHistoryProvider`, `SignozContextProvider`, `config.signoz`, `infra/signoz/` (tracked files), `casting.yaml`, `casting.yaml.lock`.
- Remove `SIGNOZ_*` from `.env.example`, `docker-compose.yml`, `render.yaml`; drop `host.docker.internal` OTel default; update `.gitignore` Foundry block, `scripts/verify-vps-deploy.sh`, issue templates.
- Update `README.md`, `PROJECT_OVERVIEW.md`, `CURSOR_GUIDE.md`, `CONTRIBUTING.md`, `demoscript.md`, dashboard landing copy.
- Untracked local files under `infra/signoz/` and `pours/` are not touched by git; I'll list them for you to delete manually.
- Check for unused npm dependencies (none SigNoz-specific today).
- Done:
  - Removed `config.signoz` and the `SIGNOZ_*` env vars. The compose OTLP default is now empty, so export is off.
  - Deleted the tracked `infra/signoz/*` files plus `casting.yaml` and `casting.yaml.lock`.
  - Removed the `.gitignore` Foundry block and the SigNoz probes in `verify-vps-deploy.sh`.
  - Issue templates: the SigNoz contact link is gone.
  - Rewrote the docs; the demo script's "SigNoz proof" segment is now `runs:inspect`.
  - Removed `@opentelemetry/sdk-trace-base`. Nothing imported it directly, and `sdk-node` still brings it in.
  - The n8n workflow's `host.docker.internal:3001` URLs stay, since they point at the backend.

### Stage 6 — Verification

- With SigNoz stopped: `npm run happy-path`, `npm run happy-path:drift`, plus the dashboard **Start run (inject drift)** → **Reject & recover** flow (manual steps provided).
- Compare against the baseline above: same statuses, scores, checkpoint labels, recovery count; explanation text changes only in its context note; no ~4 s / ~12 s timeouts.
- Mark the stacked PRs ready for review. Do not merge.

#### Results (22 Dec 2026, `stage-6/verification`)

SigNoz was stopped: Docker Desktop and the Ubuntu WSL distro were both down. The old Windows `netsh portproxy` rules on 127.0.0.1 ports 4317, 4318, 8000 and 8080 still accepted connections but never answered. That is harsher than "connection refused", so Mode B below covers the worst case. No LLM key was set.

Static checks: backend `typecheck` and `npm test` pass (19/19). Dashboard `typecheck` and `build` pass.

The dashboard flow was driven through the same REST calls the UI makes: `POST /runs/demo {injectDrift:true}`, poll `GET /runs/:id` until `awaiting_approval`, then `POST /runs/:id/decision {decision:"reject"}`.

| Path | Baseline (Stage 0) | Mode A: export off | Mode B: export to the hanging `localhost:4318` |
|---|---|---|---|
| `happy-path` | completed, all scores 0, 5 checkpoints, ~32 s | completed, scores 0, ~6 s | completed, scores 0, ~6 s |
| `happy-path:drift` | paused at 40 (`budget_breach`), reject, rollback to `search_complete`, completed, recoveries 1, ~51 s | same, ~7 s | same, ~7 s |
| Dashboard inject drift → Reject & recover | not recorded | paused at 40 after ~1 s, reject, rollback to cp-1 `search_complete`, completed, recoveries 1, ~6 s | same, ~6 s |

- **Checkpoint labels:** same in every drift run: `plan_generated, search_complete, option_selected ($1200), option_selected ($189), before_booking, pre_irreversible`.
- **Dashboard feed:** in order:
  - search in policy
  - the local-context explanation (`contextSource=local`, `contextOk=true`)
  - the approval pause, then the operator rejection
  - recovery
  - select, confirm and book in policy
  - "Run completed after recovery".
- **Explanation:** only sentence 2 changed. It now carries the local note ("…the plan expected select_flight for "select" within $400, and the last checkpoint before this step is "search_complete" ($0 spent)") instead of the MCP-degraded note.
- **Mode B:** the backend logged one `[otel] export failed … timed out (3000 ms)` warning and suppressed the rest. No run was slowed or blocked, and the CLI's `shutdownOtel()` returned promptly.
- **Already true at baseline:** `RunSummary.budgetConsumed` reports 378 (select + book at $189 each) on both clean and recovered runs. This work didn't change it.

---

## 4. Risks and notes

- **Behaviour parity:** with the agreed uplift decision, scores should match the baseline exactly; the explanation sentence 2 will change (local context instead of the MCP-degraded note).
- **Wire contract change** (`mcpInvoked`/`mcpOk` → `contextSource`/`contextOk`) affects the deployed Vercel dashboard + Render backend; both must be redeployed together.
- **Docs drift:** `CURSOR_GUIDE.md` architectural rules 1–4 are rewritten around local history / local context, not deleted.
