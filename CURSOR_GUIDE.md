# Cursor Build Guide — Nights Watch

**Read this entire document before writing any code.** This is your primary spec. `PROJECT_OVERVIEW.md` in the repo root is the companion human-facing doc — if anything here seems ambiguous, check there first; if still unclear, stop and ask rather than guessing.

You are building **Nights Watch**: a runtime resilience system for AI agents that treats its own run history as a control plane, not a passive dashboard. An n8n workflow acts as the agent (the Executor). A TypeScript backend supervises it, scoring every action against an original plan, explaining violations in plain language, pausing before out-of-scope or irreversible actions, rolling back to the last safe checkpoint, and resuming — all without ever restarting from scratch.

---

## 1. Non-Negotiable Architectural Rules

These rules override convenience, speed, or "it would be simpler to just—" instincts. If a shortcut would violate one of these, stop and flag it instead of taking the shortcut silently.

1. **The Supervisor (Backend) owns execution state.** Rollback correctness depends only on the Backend's own local checkpoint store (SQLite — see Section 4), never on telemetry or a span attribute.
2. **Every checkpoint also emits a correlated `checkpoint.created` OTel span** (same `checkpoint.id` as the local store) for visibility. Export is optional (`OTEL_EXPORTER_OTLP_ENDPOINT`); the span is never the source of truth for rollback mechanics.
3. **Data source classification is fixed, do not blur it:**
   - **Live/critical-path context** (current node, current checkpoint, current tool, current execution state, current token usage) → always sourced from the Backend's own state, immediate/synchronous.
   - **Decision-support context** (previous policy scores this run, budget hint, recent steps, checkpoints) → sourced from local history via `HistoryProvider` / `ContextProvider`; may degrade, never blocks.
4. **Decision-support access is split by consumer:**
   - **Policy Engine → `HistoryProvider`** (`backend/src/history`). Records every evaluation, reads prior scores before scoring. Prior elevated scores are informational (weight 0) and never change the score.
   - **Explanation Layer → `ContextProvider`** (`backend/src/explanation/context`). Gathers plan, recent steps, checkpoints and fired rules to ground the LLM or the deterministic fallback.
5. **n8n is the Executor and only the Executor.** It runs the actual workflow steps (search, select, confirm, book) and reports results back to the Backend. It does not make policy decisions and does not own state.
6. **Terminology lock — use these exact terms in code (types, function names, variable names), comments, logs, and UI copy. Do not introduce synonyms:**
   - `Supervisor` (never "controller," never "watcher" in code — "watcher" is marketing copy only)
   - `PolicyEngine` (never "drift detector," never "anomaly detector")
   - `PolicyScore` / `PolicyEvaluation` (never "drift score")
   - `Checkpoint` (never "snapshot," never "backup")
   - `RecoveryEngine` (never "rollback service" as the primary name — RecoveryEngine owns rollback, re-plan, and resume together)
   - `ExplanationLayer` (never "reasoning module" or similar)
7. **No ML/embedding-based scoring.** The Policy Engine is rule-based by design (called "policy," not "detection," specifically because it's a set of explicit, inspectable rules with weights — not a learned/opaque model). Do not introduce a classifier or embedding similarity check, even if it seems like it'd improve accuracy — it contradicts the project's own thesis and adds risk with no judging upside.
8. **One scenario only: travel booking.** Do not build scenario abstraction layers "just in case." Hardcode to this domain. Generalization is explicitly cut scope (see `PROJECT_OVERVIEW.md` Section 5).

---

## 2. Repo Structure

Set this up first, before any feature code:

```
/nights-watch
  /backend
    /src
      /supervisor        # orchestration: receives n8n step reports, decides continue/pause/rollback
      /policy-engine      # rule definitions, scoring (reads HistoryProvider)
      /history            # HistoryProvider: local SQLite policy history + run report
      /checkpoint-manager # local store (SQLite) + checkpoint span emission
      /recovery-engine    # rollback, re-plan trigger, resume, recovery metrics emission
      /explanation-layer  # LLM call + local ContextProvider
      /planner            # initial plan generation LLM call
      /otel               # OpenTelemetry SDK setup, span/metric helpers, shared instrumentation
      /api                # REST endpoints + WebSocket server for dashboard
      /types              # shared TypeScript types (Checkpoint, Plan, PolicyEvaluation, etc.)
      /config              # env var loading, constants (thresholds, weights)
    /test
  /dashboard
    /src
      /components
      /hooks              # WebSocket hook, API client hooks
      /pages
      /types              # can re-export/mirror backend types where practical
  /n8n-workflows
    travel-booking.json    # exported n8n workflow definition
  PROJECT_OVERVIEW.md
  CURSOR_GUIDE.md
  README.md
  .env.example
```

Do not deviate from this structure without a clear reason logged in a comment or commit message.

---

## 3. Build Order — Follow Sequentially, Checkpoint After Each Phase

Each phase below ends with a **Checkpoint** — a concrete, testable state that must be true before moving to the next phase. Do not proceed past a checkpoint that isn't actually met; do not skip ahead because a later phase seems more interesting.

### Phase 0 — Scaffolding
- Set up repo structure (Section 2).
- Initialize backend (TypeScript, Fastify recommended), dashboard (React + TS + Tailwind), and `.env.example` with all required keys (see `PROJECT_OVERVIEW.md` Section 4).
- Set up OpenTelemetry SDK in `/backend/src/otel` with export optional (no-op when `OTEL_EXPORTER_OTLP_ENDPOINT` is unset).

**Checkpoint 0:** The backend starts with no collector configured, and `npm run otel:test` delivers a span when one is.

### Phase 1 — Plan + Executor Wiring (n8n)
- Build the `travel-booking` n8n workflow: search step → select step → confirm step → book step, each calling a mocked API (mock JSON responses, per `PROJECT_OVERVIEW.md` Section 4.6). Each node reports its result to the Backend via webhook/HTTP call.
- Build the Planner module: one LLM call, input = user task string, output = structured plan (ordered steps, expected tool per step, expected scope/constraints like max price). Define this as a strict TypeScript type — do not accept loosely-typed/freeform LLM output; validate/parse it.
- Wire the Backend to receive n8n step-completion callbacks and log them as spans (no policy logic yet — just get the full happy path executing end to end).

**Checkpoint 1:** Running the full happy-path scenario (no injected drift) completes all four steps in order, and the Planner's structured plan is visible/logged. No policy evaluation, no checkpoints yet — just confirm the whole plumbing works end to end.

### Phase 2 — Checkpoint Manager
- Implement the local checkpoint store (SQLite recommended for a one-week build: simple, zero external ops dependency, durable).
- Checkpoint schema (see Section 5 below for full field list) — implement as a strict TypeScript type/interface first, then the store.
- Emit a checkpoint at each of the four plan-defined milestones (plan generated / search complete / option selected / before booking).
- Each checkpoint write to the local store also emits a `checkpoint.created` span, same `checkpoint.id`, carrying a summary (full state lives in the local store).

**Checkpoint 2:** Running the happy path produces the milestone checkpoints in the local store, inspectable via `npm run checkpoints:list -- <runId>`. The local store is what rollback reads from.

### Phase 3 — Policy Engine
- Implement rule-based policy evaluation as a set of explicit, named rules with weights (see Section 6 for the starter rule set — extend if needed but keep it rule-based and inspectable).
- Read decision-support context (previous policy scores this run, cumulative budget hint) from `HistoryProvider`, and record every evaluation back into it.
- Produce a `PolicyEvaluation` result per action: `{ score: number, ruleTrace: RuleResult[], timestamp, checkpointId }`.
- Emit the Policy Score as a custom OTel metric (not just a log) on every evaluation.

**Checkpoint 3:** Injecting a drift scenario (see Section 6) produces a visibly higher Policy Score than the non-drifted steps, and `npm run runs:inspect -- <runId>` shows every evaluation with its fired rules.

### Phase 4 — Explanation Layer
- Implement the second LLM call, triggered only when Policy Score crosses the pause threshold.
- Input to this call: the plan, the rule-trace from the triggering PolicyEvaluation, the actual action taken, plus local context from `ContextProvider` (recent steps, checkpoints, fired rules). With no LLM key, a deterministic explanation uses the same context.
- Constrain output to 1–2 plain-language sentences.
- Emit the explanation as a `policy.explanation` span event attached to the same trace/span where the violation occurred.
- Push the explanation to the dashboard via WebSocket (with `contextSource` / `contextOk`) as soon as it's generated.

**Checkpoint 4:** Injecting drift produces a plain-language explanation live on the dashboard's explanation feed within a couple seconds of the violation, with the context badge showing `context ok`.

### Phase 5 — Recovery Engine
- Implement rollback: given a `PolicyEvaluation` that exceeds the rollback threshold, look up the last valid checkpoint from the **local Checkpoint Manager store** (never from telemetry), discard state past that point, restore in-memory execution state from it.
- Implement re-plan: call the Planner again with the restored state + original goal as context, get a fresh plan segment, hand control back to the Supervisor to resume driving n8n from the restored point.
- Implement the severity-to-action policy explicitly as a small, readable lookup/switch — not scattered if-statements across the codebase:
  - low severity → auto re-plan, resume
  - medium severity → pause, await human approval (if built this week) or auto re-plan if human-approval UI isn't ready yet
  - high severity / irreversible-action risk → rollback to last checkpoint, then re-plan
  - severity breaching a hard ceiling → hard stop, no auto-resume
- Emit all five recovery metrics (Section 8) as OTel custom metrics on every recovery attempt/outcome.

**Checkpoint 5:** The full loop works end-to-end without manual intervention: happy path → injected drift → Policy Score spike → explanation generated → pause → rollback → re-plan → resume → task completes successfully. All five recovery metrics update on the dashboard after the run. Run this at least 3 times in a row successfully before moving on — this is the core demo moment and must be reliable.

### Phase 6 — Dashboard
- Build the React dashboard: live Policy Score timeline with checkpoint markers overlaid, explanation feed, recovery metrics panel (all 5 metrics from Section 8), current execution status (running/paused/rolled-back/resumed).
- Wire via WebSocket for live updates; REST for initial load / historical queries.
- Keep visual design simple and legible over feature-rich — this is a demo surface, not a production admin panel.

**Checkpoint 6:** Running the full scenario live updates the dashboard in real time with no manual refresh, and every event in the demo script (`PROJECT_OVERVIEW.md` Section 7) is visibly reflected on screen at the moment it happens.

### Phase 7 — Nice-to-Haves (only if Phases 0–6 are solid and time remains)
In strict priority order — do not start #2 before #1 is done, do not start #3 before #2 is done:
1. **Human-approval UI** — approve/reject control on the dashboard, wired to the medium-severity pause branch in the Recovery Engine's severity lookup. Log the human's decision as a span event correlated to the same trace/run.
2. **Auto-checkpoints before irreversible actions** — Checkpoint Manager automatically creates a checkpoint immediately before any n8n step tagged `irreversible: true` (the booking step), independent of the plan-defined checkpoint schedule.
3. **Dynamic budget tracking** — token/cost gauge on the dashboard, hard-stop when a budget ceiling is reached regardless of Policy Score.

### Phase 8 — Demo Prep
- Write/finalize README (project pitch, architecture summary, setup instructions, how to run the demo).
- Rehearse the demo script at least twice, timed.
- Record a backup demo video in case live demo has issues during presentation.

---

## 4. Checkpoint Data Schema (implement as a strict TypeScript type)

```
interface Checkpoint {
  id: string;              // e.g. "run-abc123-cp-2"
  runId: string;            // groups all checkpoints for one execution
  index: number;            // 0, 1, 2, 3...
  label: string;            // e.g. "flight_selected"
  planStep: string;         // which plan step this corresponds to
  state: Record<string, unknown>; // serialized snapshot: artifacts, selected options, intermediate outputs needed to resume
  budgetConsumed: number;    // cost/tokens spent up to this point
  timestamp: string;         // ISO8601
  trustContext: Record<string, unknown>; // which data sources fed decisions up to this point
}
```

This full object lives in the local store (Phase 2). The `checkpoint.created` span should carry `id`, `runId`, `index`, `label`, `planStep`, `budgetConsumed`, `timestamp` as attributes — `state` and `trustContext` can be summarized or omitted from the span if large, since they're not needed there for rollback (rollback reads the local store).

---

## 5. Starter Policy Rule Set (extend as needed, keep it rule-based)

Implement as an array of named, weighted rules the Policy Engine evaluates against each proposed/actual action:

- **Tool mismatch** — actual tool called ≠ tool specified in the plan for this step → high weight
- **Budget breach** — cost/price of the action exceeds the plan's stated budget ceiling → high weight
- **Target mismatch** — recipient/domain/target of the action not in the plan's expected target set → high weight
- **Step-order violation** — step executed out of the plan's expected order or skips ahead → medium weight
- **Minor parameter deviation** — same tool/target, small parameter differences within plausible range → low weight

Each rule returns `{ ruleName, fired: boolean, weight, detail }`. The Policy Score is a weighted aggregate of fired rules (define the exact formula in code and document it in a comment — keep it simple and inspectable, e.g. sum of fired weights, capped at 100).

---

## 6. Demo Drift Injection (build this as a deliberate, controllable test path)

Do not rely on genuinely random/unpredictable API responses to trigger the demo's drift moment. Build an explicit "inject drift" trigger (e.g. a query param, config flag, or dedicated test endpoint) that deterministically causes either:
- the mocked search step to return a $1,200 option that the agent then attempts to select/book, or
- the agent's flow to attempt an additional, unrequested hotel-booking step.

This needs to fire reliably on demand during a live presentation — treat this as a first-class feature, not an afterthought.

---

## 7. Recovery Metrics (implement all five as real OTel custom metrics)

- **Policy Score** — gauge, per evaluation, 0–100.
- **Recovery Time** — histogram, duration from rollback initiated (`checkpoint.restored` event) to next successful post-recovery tool call.
- **Rollback Success Rate** — ratio: successful post-rollback completions / total rollback attempts.
- **Recovery Attempts** — counter, incremented on every rollback or re-plan trigger.
- **Recovered Executions** — counter, incremented when a run hits ≥1 policy violation but still completes the original goal successfully.
- **False Positive Rate** — ratio: violations later judged not actually problematic / total violations flagged. For the hackathon build, seed this via a small labeled test set (~10 runs, some legitimate deviations, some real violations) rather than building live human-labeling infrastructure — a simple config/fixture file mapping test-run outcomes to "true violation" / "false positive" is sufficient.

All five must appear on one dashboard panel/row ("Recovery Health") in the React dashboard (and are exported as OTel metrics when a collector is configured).

---

## 8. Code Quality Rules

1. **Strict TypeScript everywhere** (`strict: true` in `tsconfig.json`, both backend and dashboard). No `any` except where genuinely unavoidable (e.g. raw LLM response parsing before validation) — and even then, narrow it immediately via a parser/type guard, don't let `any` propagate.
2. **Validate all LLM outputs** (plan generation, re-plan, explanation) against a defined schema/type before using them downstream. LLMs producing malformed structured output is a real failure mode — don't assume well-formed JSON, parse defensively.
3. **No hardcoded magic numbers for thresholds/weights** — define them as named constants in `/backend/src/config`, documented with a one-line comment explaining the reasoning (e.g. `const ROLLBACK_THRESHOLD = 70; // policy score above this forces rollback rather than auto-replan`).
4. **Every span/metric emission goes through the shared `/backend/src/otel` helpers** — don't scatter raw OTel SDK calls across modules; centralize span/metric creation so naming stays consistent (`checkpoint.created`, `policy.evaluation`, `policy.explanation`, `checkpoint.restored`, `recovery.outcome`).
5. **Keep the severity-to-action policy in one place** (Section 3, Phase 5) — a single, readable function/switch, not scattered conditionals across the Supervisor and Recovery Engine.
6. **Write a short comment at the top of each core module** (`policy-engine`, `checkpoint-manager`, `recovery-engine`, `explanation-layer`) stating its single responsibility and which decision-support provider (`HistoryProvider` vs `ContextProvider`) it uses, if any — this keeps the architectural rules from Section 1 visible in the code itself, not just in this doc.
7. **No premature abstraction.** Don't build a generic "AgentAdapter" interface for supporting multiple agent frameworks, don't build a generic "scenario" abstraction for multiple demo scenarios. This project is scoped to one agent (n8n travel-booking) — build directly against that, per Section 1 rule 8.
8. **Commit in small, checkpoint-aligned units.** Ideally one or a few commits per Phase in Section 3, with commit messages referencing the phase (e.g. "Phase 2: Checkpoint Manager local store + correlation spans"). This makes it easy to verify each checkpoint was actually met before moving on.
9. **Every module that calls out to an external service (OTLP collector, n8n webhook, LLM API) or reads decision-support history must handle failure gracefully** — timeouts, malformed responses, service unavailability — and log the failure as its own span/event rather than crashing the Supervisor loop. Unavailable history degrades the Policy Engine's context; an unreachable collector is logged once and ignored (reinforces Section 1 rule 1: the Supervisor keeps functioning on its own state).

---

## 9. When To Stop and Ask Instead of Guessing

- If a change would make rollback or scoring depend on an external service, stop and flag it — decision support must stay local and degradable.
- If a Phase's Checkpoint (Section 3) genuinely can't be met as specified within reasonable effort, stop and report what's blocking it rather than quietly shipping a weaker version and moving on.
- If asked to add scope beyond what's in `PROJECT_OVERVIEW.md` Section 5 (Must-have / Nice-to-have / Cut), flag the conflict rather than building it.
