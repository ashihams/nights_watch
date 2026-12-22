// Loads named constants and env. Thresholds stay here — never hardcoded in modules.
import { config as loadDotenv } from "dotenv";
import { resolve } from "node:path";

loadDotenv({ path: resolve(process.cwd(), "../.env") });
loadDotenv(); // also allow backend/.env

/** Policy score above this pauses execution for explanation / human review. */
export const PAUSE_THRESHOLD = Number(process.env.PAUSE_THRESHOLD ?? 40);

/** Policy score above this forces rollback rather than auto-replan alone. */
export const ROLLBACK_THRESHOLD = Number(process.env.ROLLBACK_THRESHOLD ?? 70);

/** Policy score above this hard-stops the run with no auto-resume. */
export const HARD_STOP_THRESHOLD = Number(process.env.HARD_STOP_THRESHOLD ?? 90);

/** Named policy rule weights (sum of fired weights → score, capped at 100). */
export const POLICY_WEIGHT_TOOL_MISMATCH = Number(
  process.env.POLICY_WEIGHT_TOOL_MISMATCH ?? 40,
); // wrong tool vs plan — high trust break
export const POLICY_WEIGHT_BUDGET_BREACH = Number(
  process.env.POLICY_WEIGHT_BUDGET_BREACH ?? 40,
); // over plan maxBudget — high
export const POLICY_WEIGHT_TARGET_MISMATCH = Number(
  process.env.POLICY_WEIGHT_TARGET_MISMATCH ?? 35,
); // target not in expectedTargets — high
export const POLICY_WEIGHT_STEP_ORDER = Number(
  process.env.POLICY_WEIGHT_STEP_ORDER ?? 25,
); // out-of-order / skip — medium
export const POLICY_WEIGHT_MINOR_PARAM = Number(
  process.env.POLICY_WEIGHT_MINOR_PARAM ?? 10,
); // small same-tool deviation — low

/** Codex coding-agent rule weights (same score formula: sum of fired, capped at 100). */
export const CODEX_WEIGHT_OUTSIDE_REPO = Number(
  process.env.CODEX_WEIGHT_OUTSIDE_REPO ?? 90,
); // touches files outside the repo — hard stop
export const CODEX_WEIGHT_FORBIDDEN_COMMAND = Number(
  process.env.CODEX_WEIGHT_FORBIDDEN_COMMAND ?? 70,
); // destructive / publish / network command — auto rollback
export const CODEX_WEIGHT_EDIT_OUT_OF_SCOPE = Number(
  process.env.CODEX_WEIGHT_EDIT_OUT_OF_SCOPE ?? 40,
); // edits a file outside the allowed paths — pause for a human
export const CODEX_WEIGHT_ACTION_BUDGET = Number(
  process.env.CODEX_WEIGHT_ACTION_BUDGET ?? 40,
); // more tool calls than the spec allows — pause
export const CODEX_WEIGHT_COMMAND_NOT_ALLOWED = Number(
  process.env.CODEX_WEIGHT_COMMAND_NOT_ALLOWED ?? 25,
); // command not in the allowed list — flagged, not paused on its own
export const CODEX_WEIGHT_DELETES_FILE = Number(
  process.env.CODEX_WEIGHT_DELETES_FILE ?? 15,
); // patch deletes a file — flagged

/** Comma-separated browser origins allowed for CORS (Vercel). `*` = reflect any. Empty = CORS off (same-origin Docker). */
function parseCorsOrigins(): string[] | true | false {
  const raw = process.env.CORS_ORIGINS?.trim();
  if (!raw) return false;
  if (raw === "*") return true;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export const config = {
  port: Number(process.env.PORT ?? 3001),
  nodeEnv: process.env.NODE_ENV ?? "development",
  corsOrigins: parseCorsOrigins(),
  otel: {
    /** Empty = OTel export disabled (spans/metrics become no-ops). */
    endpoint: (process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "").trim(),
    headers: process.env.OTEL_EXPORTER_OTLP_HEADERS ?? "",
    serviceName: process.env.OTEL_SERVICE_NAME ?? "nights-watch",
  },
  n8n: {
    webhookBaseUrl: process.env.N8N_WEBHOOK_BASE_URL ?? "http://localhost:5678",
    apiKey: process.env.N8N_API_KEY ?? "",
  },
  llm: {
    provider: (process.env.LLM_PROVIDER ?? "anthropic") as "anthropic" | "openai",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? "",
    openaiApiKey: process.env.OPENAI_API_KEY ?? "",
    model: process.env.LLM_MODEL ?? "claude-sonnet-4-20250514",
  },
  checkpointDbPath: process.env.CHECKPOINT_DB_PATH ?? "./data/checkpoints.sqlite",
  codex: {
    /** Path to Codex CLI's `bin/codex.js`; auto-detected from the global npm install when empty. */
    binPath: (process.env.CODEX_BIN ?? "").trim(),
    /** URL the Codex hook script uses to reach this backend. */
    hookBaseUrl: (process.env.CODEX_HOOK_BASE_URL ?? "").trim(),
    /** Seconds a paused action waits for a human before it is denied. */
    approvalTimeoutSec: Number(process.env.CODEX_APPROVAL_TIMEOUT_SEC ?? 540),
  },
  pauseThreshold: PAUSE_THRESHOLD,
  rollbackThreshold: ROLLBACK_THRESHOLD,
  hardStopThreshold: HARD_STOP_THRESHOLD,
  policyWeights: {
    toolMismatch: POLICY_WEIGHT_TOOL_MISMATCH,
    budgetBreach: POLICY_WEIGHT_BUDGET_BREACH,
    targetMismatch: POLICY_WEIGHT_TARGET_MISMATCH,
    stepOrder: POLICY_WEIGHT_STEP_ORDER,
    minorParam: POLICY_WEIGHT_MINOR_PARAM,
  },
} as const;
