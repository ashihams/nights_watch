/**
 * HistoryProvider backed by the local SQLite store (same DB file as checkpoints).
 * Stores every PolicyEvaluation per run so the Policy Engine can read prior scores
 * without any network dependency.
 */
import type { DatabaseSync } from "node:sqlite";
import { getCheckpointDb } from "../checkpoints/store.js";
import type { PolicyEvaluation } from "../types/policy.js";
import type { HistoryProvider, PriorPolicyContext } from "./types.js";

export interface StoredEvaluation {
  runId: string;
  stepId: string;
  checkpointId: string;
  score: number;
  ruleTraceJson: string;
  timestamp: string;
}

const initialized = new WeakSet<DatabaseSync>();

function ensureSchema(db: DatabaseSync): void {
  if (initialized.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS policy_evaluations (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      step_id TEXT NOT NULL,
      checkpoint_id TEXT NOT NULL,
      score REAL NOT NULL,
      rule_trace_json TEXT NOT NULL,
      ts TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_policy_evaluations_run
      ON policy_evaluations(run_id, seq);
  `);
  initialized.add(db);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function latestBudget(db: DatabaseSync, runId: string): number | null {
  try {
    const row = db
      .prepare(
        `SELECT budget_consumed FROM checkpoints
         WHERE run_id = ? ORDER BY ts DESC, idx DESC LIMIT 1`,
      )
      .get(runId) as { budget_consumed?: number } | undefined;
    return typeof row?.budget_consumed === "number" ? row.budget_consumed : null;
  } catch {
    return null;
  }
}

export interface SqliteHistoryProvider extends HistoryProvider {
  /** All stored evaluations for a run, oldest first. */
  listEvaluations(runId: string): StoredEvaluation[];
}

export function createSqliteHistoryProvider(
  getDb: () => DatabaseSync = getCheckpointDb,
): SqliteHistoryProvider {
  return {
    name: "sqlite",

    async recordEvaluation(evaluation: PolicyEvaluation): Promise<void> {
      try {
        const db = getDb();
        ensureSchema(db);
        db.prepare(
          `INSERT INTO policy_evaluations
            (run_id, step_id, checkpoint_id, score, rule_trace_json, ts)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          evaluation.runId,
          evaluation.stepId,
          evaluation.checkpointId,
          evaluation.score,
          JSON.stringify(evaluation.ruleTrace),
          evaluation.timestamp,
        );
      } catch (err) {
        console.warn(`[history] record failed: ${errorMessage(err)}`);
      }
    },

    async getPriorContext(runId: string): Promise<PriorPolicyContext> {
      try {
        const db = getDb();
        ensureSchema(db);
        const rows = db
          .prepare(
            `SELECT score FROM policy_evaluations WHERE run_id = ? ORDER BY seq ASC`,
          )
          .all(runId) as Array<{ score: number }>;
        return {
          previousScores: rows.map((r) => r.score),
          cumulativeBudgetHint: latestBudget(db, runId),
          available: true,
        };
      } catch (err) {
        const message = errorMessage(err);
        console.warn(`[history] degraded: ${message}`);
        return {
          previousScores: [],
          cumulativeBudgetHint: null,
          available: false,
          error: message,
        };
      }
    },

    listEvaluations(runId: string): StoredEvaluation[] {
      const db = getDb();
      ensureSchema(db);
      const rows = db
        .prepare(
          `SELECT run_id, step_id, checkpoint_id, score, rule_trace_json, ts
           FROM policy_evaluations WHERE run_id = ? ORDER BY seq ASC`,
        )
        .all(runId) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        runId: String(r.run_id),
        stepId: String(r.step_id),
        checkpointId: String(r.checkpoint_id),
        score: Number(r.score),
        ruleTraceJson: String(r.rule_trace_json),
        timestamp: String(r.ts),
      }));
    },
  };
}

export const sqliteHistoryProvider = createSqliteHistoryProvider();
