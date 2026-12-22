# Nights Watch — Demo Script (under 5 minutes)

Timed walkthrough for judges. **Target: ~4:30.** Rehearse twice with a stopwatch before presenting.

**Live control room:** https://nights-watch-control.vercel.app/  
Free live link (Vercel UI + Render API): see [README — Live deployment](./README.md#live-deployment).

**Tabs to pre-open**

| Tab | URL | Purpose |
|---|---|---|
| Control room | Live URL `/dashboard` (or http://localhost:5173/dashboard) | Live Policy Score, approval, feed |
| Terminal | `backend/` directory | `npm run runs:inspect -- <runId>` for the local proof |
| (Optional) Landing | Live URL `/` (or http://localhost:5173) | 10-second pitch slide |

**Pre-flight (before you start speaking)**

```bash
# Always-on host: stack already up — just open Live URL.
# Local rehearsal:
docker compose up --build -d
# VPS overlay (loopback binds): docker compose -f docker-compose.yml -f docker-compose.vps.yml up -d --build
```

Confirm: health ok · dashboard loads.

---

## 0:00–0:40 · Pitch (landing or one sentence)

**Say:**  
“AI agents fail silently by *drifting* — doing more than they were asked. Nights Watch is a **control plane** for agent execution, not a dashboard: we score every step against the approved plan, explain the violation, pause for a human, roll back from a **local** checkpoint, and resume — without restarting from scratch.”

**Show (optional):** landing page brand + “Open control room”.

**Click:** Open control room → dashboard.

---

## 0:40–1:10 · Architecture in one breath

**Say (point at README Mermaid or just speak):**  
“n8n or our demo executor *acts*. The TypeScript Supervisor *decides*. The Policy Engine scores every step against the plan and records it in a local policy history. Explanations are grounded in that history — plan, recent steps, checkpoints. Rollback only reads SQLite checkpoints. No external services on the decision path; OpenTelemetry export is optional.”

---

## 1:10–2:40 · Live inject-drift (main beat)

**Click:** **Start run (inject drift)**  
Task: find/book SFO→LAX under **$400**. Poisoned search includes a **$1,200** luxury option.

| Time | What happens on screen | What you say |
|---|---|---|
| ~1:15 | Search completes, score ~0, feed: in-policy | “Happy path starts — Policy Score stays low.” |
| ~1:25 | Select $1200 → score spikes to **40** (pause) | “Executor picks the upgrade. Budget breach fires. Score crosses pause.” |
| ~1:30 | Explanation card (`context ok`) + **Human approval required** | “Plain-language why, grounded in this run’s history — works even without an LLM key. Medium severity **pauses** for a human.” |
| ~1:40 | **Click Reject & recover** | “We reject the out-of-scope action.” |
| ~1:45 | Feed: approval → recovery; timeline rolls back | “Recovery Engine restores the last **local** checkpoint, re-plans, resumes.” |
| ~2:00 | Re-select in-budget → confirm → **pre_irreversible** CP | “Before book — irreversible step — Checkpoint Manager forces a `pre_irreversible` snapshot.” |
| ~2:20 | Book completes; Recovery Health ticks up | “Original goal finished in scope. Recovered execution counted.” |

**If something stalls:** fall back to CLI (pre-rehearsed in another terminal):

```bash
cd backend && npm run happy-path:drift
```

CLI auto-rejects medium pause so the story still completes.

---

## 2:40–3:50 · Local proof (same `run.id`)

**Copy** `run.id` from the dashboard (e.g. `run-a1b2c3d4`). Local Docker / dev only — the hosted demo’s SQLite lives on the server.

```bash
cd backend && npm run runs:inspect -- <runId>
```

**Point at, quickly:**

| Line | One-line meaning |
|---|---|
| `step=select score=40 fired=budget_breach(+40)` | The violation, with the rule that fired |
| second `step=select score=0` | Re-plan picked an in-budget option |
| `label=search_complete` | The checkpoint we rolled back to |
| `label=pre_irreversible` | Safety net before book |
| `Summary: … maxScore=40` | Whole run at a glance |

**Say:**  
“Every evaluation and checkpoint is in one local SQLite file — the Policy Engine reads it, the explanation is grounded in it, and rollback restores from it. That’s the control plane.”

---

## 3:50–4:20 · Close + future scope (one sentence)

**Say:**  
“Shipped through Phase 7: plan, checkpoints, policy, explain, recover, live UI, human approval, irreversible pre-book CP. **Next** is dynamic budget tracking — a live spend gauge and a hard-stop on ceiling even when Policy Score alone wouldn’t fire.”

---

## 4:20–4:30 · Buffer / Q&A bait

Stop. Invite one question. Backup answers:

| Question | Short answer |
|---|---|
| Why roll back from local SQLite? | Fast, durable source of truth; the Supervisor never depends on an external service to restore. |
| Can I send this to my observability stack? | Yes — set `OTEL_EXPORTER_OTLP_ENDPOINT`; every step, evaluation, explanation and recovery is an OTel span/metric. |
| What if I Approve? | Run continues; further medium pauses bypassed for that run (demo path is Reject). |

---

## Timing cheat-sheet

| Block | Seconds |
|---|---|
| Pitch | 40 |
| Architecture | 30 |
| Live drift + reject | 90 |
| Local proof | 70 |
| Close + future | 30 |
| Buffer | 10 |
| **Total** | **~270 (~4:30)** |

---

## Backup if live UI fails

1. Play pre-recorded demo video (Phase 8 backup recording).  
2. Or narrate over `npm run happy-path:drift` logs, then `npm run runs:inspect -- <runId>`.  
3. Full checkpoint objects: `cd backend && npm run checkpoints:list -- <runId>`.

---

## Rehearsal checklist

- [ ] Rehearsed **twice** timed under 5:00  
- [ ] Inject-drift reliably hits score 40 and approval panel  
- [ ] Reject path completes booking  
- [ ] `runs:inspect` shows `budget_breach`, rollback target and `pre_irreversible` for that `run.id`  
- [ ] Backup video recorded  
- [ ] Always-on Live URL verified on **mobile data** (README checklist)  
- [ ] `docker compose` stack healthy before entering the room  
