# Nights Watch

Runtime resilience for AI agents — **a control plane for agent execution**, not a passive dashboard.

An n8n (or CLI) travel-booking agent executes a plan. A TypeScript **Supervisor** scores every step against that plan, explains violations in plain language, pauses for human approval on medium severity, rolls back to a local checkpoint before irreversible actions, re-plans, and resumes — without restarting from scratch.

Nights Watch is self-contained: policy history, explanation context and checkpoints all live in a local SQLite file. OpenTelemetry export is optional and works with any OTLP collector.

Companion docs: [`PROJECT_OVERVIEW.md`](./PROJECT_OVERVIEW.md) · [`CURSOR_GUIDE.md`](./CURSOR_GUIDE.md) · [`CONTRIBUTING.md`](./CONTRIBUTING.md)

---

## Status

| Phase | Focus | Status |
|---|---|---|
| 0 | Scaffold + optional OTel export | Done |
| 1 | Plan + Executor (n8n / happy-path harness) | Done |
| 2 | Checkpoint Manager (SQLite + `checkpoint.created`) | Done |
| 3 | Policy Engine (rules + local history + score) | Done |
| 4 | Explanation Layer (local context + LLM + `policy.explanation`) | Done |
| 5 | Recovery Engine (rollback → re-plan → resume) | Done |
| 6 | Live React dashboard (Art Deco control room) | Done |
| 7 | Human approval + pre-irreversible checkpoints | Done |
| 8 | Demo prep (README, demo script, free live link) | Done · live on Vercel + Render |

---

## Architecture

The Supervisor owns **execution state** and **policy history**, both in local SQLite. Rollback reads only from the checkpoint store. Every checkpoint, policy evaluation, explanation and recovery outcome is also emitted as an OTel span/metric — exported only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.

```mermaid
flowchart TB
  subgraph Operators["Operators"]
    UI["React dashboard<br/>Control room · /ws live feed"]
  end

  subgraph Executor["Executor"]
    N8N["n8n travel-booking workflow<br/>search → select → confirm → book"]
    CLI["happy-path CLI / POST /runs/demo"]
  end

  subgraph Backend["Nights Watch Backend · TypeScript · Fastify"]
    SUP["Supervisor"]
    PLN["Planner"]
    POL["Policy Engine"]
    CP["Checkpoint Manager"]
    EXP["Explanation Layer"]
    REC["Recovery Engine"]
    SUP --> PLN
    SUP --> POL
    SUP --> CP
    SUP --> EXP
    SUP --> REC
    DB[("SQLite<br/>checkpoints · policy history")]
    CP --> DB
    POL -->|prior scores| DB
    EXP -->|local context| DB
    REC -->|restore| DB
  end

  OTLP["Optional OTLP collector<br/>(any backend)"]

  UI -->|REST + WebSocket| SUP
  N8N -->|step webhooks / prepare-step| SUP
  CLI -->|/runs/demo · /webhooks/n8n/step| SUP
  SUP -.->|OpenTelemetry SDK · if configured| OTLP
```

### Data paths

| Consumer | Reads from | Why |
|---|---|---|
| Policy Engine | **Local policy history** (SQLite) | Prior scores for this run; informational only, never changes the score |
| Explanation Layer | **Local context** (plan, recent steps, checkpoints, fired rules) | Grounds the LLM — or the deterministic fallback when no key is set |
| Rollback / resume | **Local checkpoints only** | Never reconstruct state from telemetry |

---

## Control-loop workflow

End-to-end path for the travel-booking scenario (inject-drift demo highlighted).

```mermaid
flowchart TD
  A[Start run · generate plan] --> B[Checkpoint: plan_generated]
  B --> C[Executor: search]
  C --> D[Policy evaluate]
  D -->|score low| E[Feed: in-policy step]
  E --> F[Executor: select]
  F --> G[Policy evaluate]
  G -->|score ≥ pause · medium| H[Explain with local context + LLM]
  H --> I[Status: awaiting_approval]
  I --> J{Human decision}
  J -->|Reject| K[Rollback from SQLite CP]
  J -->|Approve| L[Continue · medium bypass for rest of run]
  K --> M[Re-plan · resume]
  M --> N[Re-select in-budget]
  N --> O[Confirm]
  L --> O
  O --> P[prepare-step · pre_irreversible CP]
  P --> Q[Book]
  Q --> R[Policy evaluate]
  R -->|in policy or approved bypass| S[Complete · recovery metrics]
  G -->|score ≥ rollback · high| K
  G -->|score ≥ hard stop| T[Hard stop · no resume]
```

**Severity → action**

| Severity | Trigger (default) | Action |
|---|---|---|
| Low | score &lt; pause (40) | Continue; narrate step on feed |
| Medium | pause ≤ score &lt; rollback (70) | Pause → human Approve / Reject |
| High | rollback ≤ score &lt; hard stop (90) | Auto rollback + re-plan |
| Hard stop | score ≥ 90 | Halt; no auto-resume |

---

## Repo layout

```
backend/                           Fastify + OTel + policy / history / checkpoints / recovery / explanation
dashboard/                         React + Vite + Tailwind control room
n8n-workflows/                     travel-booking Executor export
docker-compose.yml                 Backend + dashboard
docker-compose.vps.yml             Loopback-only port bind for always-on VPS
render.yaml                        Render free backend blueprint
dashboard/vercel.json              Vercel SPA rewrites
scripts/verify-vps-deploy.sh       Post-deploy checks on the VPS
docs/remove-signoz.md              Notes on the move from SigNoz to local history
```

---

## Quick start

### 1. App env (optional)

```bash
cp .env.example .env
# Everything works with the defaults. Optional:
#   ANTHROPIC_API_KEY / OPENAI_API_KEY   richer plans & explanations
#   OTEL_EXPORTER_OTLP_ENDPOINT          export traces + metrics to any OTLP HTTP collector
```

### 2. Backend + dashboard

```bash
# Option A — Docker
docker compose up --build
# API  http://localhost:3001/health
# UI   http://localhost:5173   (/api and /ws proxied)

# Option B — local dev
cd backend && npm install && npm run dev
cd dashboard && npm install && npm run dev
```

### 3. Run the demo harness

```bash
cd backend
npm run happy-path          # clean booking under $400
npm run happy-path:drift    # $1200 bait → pause → CLI auto-reject → rollback → resume → book
```

On the dashboard: **Start run (inject drift)** → **Reject & recover** when the approval panel appears. Watch Policy Score, explanation feed, and Recovery Health update live.

### 4. Inspect a run

```bash
cd backend
npm run runs:inspect -- <runId>       # policy evaluations (fired rules) + checkpoints
npm run checkpoints:list -- <runId>   # full checkpoint objects (rollback source)
npm test                              # unit tests (history, policy, explanation, otel, run report)
```

### Optional: export telemetry

Set `OTEL_EXPORTER_OTLP_ENDPOINT` (e.g. `http://localhost:4318`) to send spans and metrics to any OTLP HTTP collector, then `npm run otel:test` to emit a smoke-test span. Spans per run (`run.id` attribute): `run.execute`, `executor.step`, `checkpoint.created`, `policy.evaluation`, `policy.explanation`, `human.decision`, `checkpoint.restored`, `recovery.outcome`. An unreachable collector is logged once and never blocks a run.

---

## Demo path (judges)

1. Open the **live control room** (URL below) — or locally: `docker compose up --build`.
2. **Start run (inject drift)** → **Reject & recover**.
3. Point out the score spike (40, `budget_breach`), the plain-language explanation, rollback to `search_complete`, the pre-irreversible checkpoint before book, and the recovered booking.
4. Optional: `npm run happy-path:drift` for an unattended CLI path, then `npm run runs:inspect -- <runId>`.

Timed walkthrough: [`demoscript.md`](./demoscript.md).

---

## Live deployment

**Live URL (control room):** https://nights-watch-control.vercel.app/  
**API:** https://nights-watch-backend.onrender.com/ (`VITE_API_URL` / CORS → this origin)

### Quick free path: Vercel (UI) + Render (API)

Best for a submission link within about an hour. No other services are needed.

```mermaid
flowchart LR
  Judges[Judges] --> Vercel[Vercel dashboard]
  Vercel -->|HTTPS REST| Render[Render Fastify + SQLite]
  Vercel -->|WSS| Render
```

#### 1. Backend on Render

1. Push this branch to GitHub.
2. [Render](https://render.com) → **New → Blueprint** (use [`render.yaml`](./render.yaml)) **or** **Web Service** → connect repo → Docker, root `backend/` (`Dockerfile`).
3. Free plan. Health check: `/health`.
4. Env vars:
   - `CORS_ORIGINS` = your Vercel URL (add after step 2), e.g. `https://nights-watch.vercel.app` (comma-separate `http://localhost:5173` if needed)
   - Optional: `ANTHROPIC_API_KEY` (deterministic demo works without it)
   - Optional: `OTEL_EXPORTER_OTLP_ENDPOINT` if you have a reachable collector; leave unset otherwise
5. Deploy → copy service URL, e.g. `https://nights-watch-backend.onrender.com`.
6. Confirm: `https://<render-host>/health` returns OK (first hit may take ~30s on free cold start).

#### 2. Dashboard on Vercel

1. [Vercel](https://vercel.com) → **Add New Project** → import repo.
2. **Root Directory:** `dashboard`
3. Framework: Vite. Build: `npm run build`. Output: `dist`.
4. Env:
   - `VITE_API_URL` = `https://<your-render-host>` (no trailing slash, no `/api`)
5. Deploy. SPA rewrite is in [`dashboard/vercel.json`](./dashboard/vercel.json).
6. Set Render `CORS_ORIGINS` to the Vercel URL and **redeploy** the backend if you created the UI second.

#### 3. Smoke test

- Open the Vercel URL → control room → **Start run (inject drift)** → **Reject & recover**.
- Cold start: wait for Render to wake if the first click is slow.
- Paste the Vercel URL into **Live URL** above and the submission form.

Local Docker / same-origin still works with **no** `VITE_API_URL` (nginx `/api` + `/ws` proxy).

---

### Optional: always-on VPS

Use this if you want the app on one always-on host (Oracle Always Free / Hetzner) instead of Vercel + Render.

**Free VM option:** [Oracle Cloud Always Free](https://www.oracle.com/cloud/free/) Ampere + Caddy + [nip.io](https://nip.io). The app alone fits comfortably in 1 OCPU / 6 GB.

### VPS architecture

```mermaid
flowchart LR
  Judges[Judges browser] -->|HTTPS nip.io| Caddy[Caddy on VPS]
  Caddy -->|127.0.0.1:5173 only| Nginx[Dashboard nginx]
  Nginx -->|same Docker network| API[Backend + SQLite]
```

Same-origin nginx proxies `/api` and `/ws` on the VPS path.

| Surface | Public? | How |
|---|---|---|
| Control room (`:5173` → nginx) | **Yes** | Caddy → `127.0.0.1:5173` only (HTTPS via Let's Encrypt on nip.io) |
| Backend `:3001` | No | Loopback; reached via nginx `/api` and `/ws` |

### 1. Create the Oracle Cloud account

1. Sign up at [oracle.com/cloud/free](https://www.oracle.com/cloud/free/) (phone + card for identity; you are not charged unless you upgrade).
2. Pick a **home region** close to you or judges — it cannot be changed later without a new account.

### 2. Create the compute instance

Console → **Compute → Instances → Create instance**.

1. Name: e.g. `nights-watch-vps`.
2. **Image and shape → Edit → Change shape:** Ampere → `VM.Standard.A1.Flex`.
3. Image: **Ubuntu 24.04** (or 22.04).
4. SSH: **Generate a key pair** and download the private key.
5. Default VCN → **Create**.

If **Out of capacity for shape VM.Standard.A1.Flex**: try another Availability Domain, retry every 10–15 minutes, or use Vercel + Render (above).

### 3. SSH in

```bash
chmod 600 ~/Downloads/ssh-key-*.key
ssh -i ~/Downloads/ssh-key-*.key ubuntu@<public-ip>
```

### 4. Open only ports 80 and 443 (both firewall layers)

OCI has a **cloud** Security List **and** a default **iptables** firewall — both must allow the port.

**Cloud (Console):** Instance → subnet → Security Lists → default → **Add Ingress Rules**:

- Source `0.0.0.0/0`, TCP **80** (Let's Encrypt HTTP-01)
- Source `0.0.0.0/0`, TCP **443** (HTTPS)

Do **not** open `3001` or `5173`.

**OS (inside SSH):**

```bash
sudo iptables -I INPUT -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT -p tcp --dport 443 -j ACCEPT
sudo apt-get update && sudo apt-get install -y iptables-persistent
sudo netfilter-persistent save
```

### 5. Install Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
docker --version
```

### 6. Clone the repo

```bash
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/ashihams/nights_watch.git
cd nights_watch
```

### 7. App env + compose (loopback publish)

```bash
cp .env.example .env
# Optional: ANTHROPIC_API_KEY / OPENAI_API_KEY / OTEL_EXPORTER_OTLP_ENDPOINT

docker compose -f docker-compose.yml -f docker-compose.vps.yml up -d --build
docker compose -f docker-compose.yml -f docker-compose.vps.yml ps
curl -s http://127.0.0.1:3001/health
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5173/
```

[`docker-compose.vps.yml`](./docker-compose.vps.yml) binds dashboard/backend to `127.0.0.1` so only Caddy (on the host) is public.

### 8. Caddy + nip.io (HTTPS, no domain)

Default hostname: public IP with dots → dashes + `.nip.io`  
(e.g. `203.0.113.45` → `https://203-0-113-45.nip.io`).

```bash
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy

IP=$(curl -s ifconfig.me)
HOST="${IP//./-}.nip.io"
echo "Judge URL will be: https://${HOST}"

sudo tee /etc/caddy/Caddyfile <<EOF
${HOST} {
    reverse_proxy 127.0.0.1:5173
}
EOF
sudo systemctl enable --now caddy
sudo systemctl reload caddy
```

First HTTPS hit may take 10–30s while Let's Encrypt issues the cert. If you already own a domain, put that name in the Caddyfile instead of nip.io and point DNS A → the instance IP.

### 9. Keep it alive across reboot

```bash
docker update --restart unless-stopped $(docker ps -q)
sudo systemctl enable caddy
```

### 10. Verification checklist

```bash
chmod +x scripts/verify-vps-deploy.sh
./scripts/verify-vps-deploy.sh "https://${HOST}"
```

Manual gates:

- [ ] Public URL works on **phone mobile data** (not home Wi‑Fi / not from the VM)
- [ ] Padlock HTTPS, dashboard loads, `/api/health` OK
- [ ] **Start run (inject drift)** → **Reject & recover** → booking completes
- [ ] `3001` / `5173` **not** reachable from the public internet
- [ ] Live URL pasted into this README + [`demoscript.md`](./demoscript.md)

---

## Future scope

### Dynamic budget tracking

**What shipped today:** the plan carries a hard `maxBudget` (e.g. $400). The Policy Engine already fires a **budget-breach** rule when a step’s `costUsd` exceeds that ceiling, which drives Policy Score and can pause / roll back / hard-stop. The dashboard shows max budget and cumulative `budgetConsumed` on the run summary. That is **policy-over-price**, not a continuous spend gauge with an independent kill switch.

**What dynamic budget would add (not built):**

1. **Live cost / token gauge** on the control room — a first-class panel that charts spend (and optionally LLM token cost) against the approved ceiling as the run progresses, not only when a rule fires.
2. **Budget-ceiling hard-stop independent of Policy Score** — today a hard stop only fires when the composite Policy Score crosses the hard-stop threshold. Dynamic budgeting would halt the Executor when `budgetConsumed >= ceiling` even if other rules keep the score below that line (e.g. many small in-tool drifts that never individually look “high severity”).
3. **Separate telemetry** — emit dedicated OTel metrics (e.g. `budget.consumed`, `budget.remaining_ratio`) so any OTLP backend's dashboards and alert rules can page on spend alone, without conflating cost with tool-mismatch or step-order weights.
4. **Planner / re-plan awareness** — feed remaining budget into re-plan prompts so recovery prefers cheaper paths after a near-ceiling run, rather than only reacting after the next over-budget select/book.

**Why it was deferred:** Phase 7 prioritized human approval and pre-irreversible checkpoints (higher demo leverage). Budget is already partially enforced via policy rules; a full gauge + independent hard-stop is the natural next control-plane loop once the demo path is stable.

**Out of scope (still cut):** multi-scenario agents, ML-based scoring, generic multi-framework SDK, production auth / multi-tenant persistence.

---

## CI

GitHub Actions on push/PR to `main`:

- Backend `npm run typecheck` + `npm test`
- Dashboard `npm run typecheck` + `npm run build`
- Sanity check that `.env` is not tracked

---

## References

Documentation and specs this project was built against:

### OpenTelemetry

- [OpenTelemetry](https://opentelemetry.io/docs/) — traces, metrics, semantic conventions
- [OTel JS / Node SDK](https://opentelemetry.io/docs/languages/js/) — optional backend instrumentation (`checkpoint.created`, `policy.evaluation`, `policy.explanation`, recovery metrics)

### Executor & app stack

- [n8n documentation](https://docs.n8n.io/) — Executor workflow (`n8n-workflows/travel-booking.json`)
- [Fastify](https://fastify.dev/) — backend HTTP + WebSocket attachment
- [Node.js `node:sqlite`](https://nodejs.org/api/sqlite.html) — checkpoint store and policy history
- [React](https://react.dev/) · [Vite](https://vitejs.dev/) · [Tailwind CSS](https://tailwindcss.com/) — dashboard

### Project specs (in-repo)

- [`PROJECT_OVERVIEW.md`](./PROJECT_OVERVIEW.md) — idea, architecture rules, scope lock, demo script outline
- [`CURSOR_GUIDE.md`](./CURSOR_GUIDE.md) — phase checklist and non-negotiable implementation rules
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — local workflow and PR expectations
- [`docs/remove-signoz.md`](./docs/remove-signoz.md) — audit and plan for running without SigNoz

---

## License

MIT — see [`LICENSE`](./LICENSE).
