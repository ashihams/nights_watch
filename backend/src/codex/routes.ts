/**
 * HTTP API for Codex mode: dashboard run control + endpoints the Codex hook
 * script calls on every PreToolUse / PostToolUse.
 */
import type { FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { listCheckpointsForRun } from "../checkpoints/store.js";
import type { HookPayload } from "./actions.js";
import { createDemoRepo } from "./demo-repo.js";
import { resolveCodexBin } from "./launcher.js";
import { codexRuns, summarizeCodexRun, type CodexRunManager } from "./runs.js";
import { DEFAULT_FORBIDDEN_COMMANDS } from "./types.js";

function hookBody(body: unknown): { runId: string; payload: HookPayload } {
  const b = (body ?? {}) as { runId?: unknown; payload?: unknown };
  return {
    runId: typeof b.runId === "string" ? b.runId : "",
    payload: (b.payload ?? {}) as HookPayload,
  };
}

function errorMessage(err: unknown): string {
  if (err instanceof ZodError) return err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  return err instanceof Error ? err.message : String(err);
}

export async function registerCodexRoutes(
  app: FastifyInstance,
  manager: CodexRunManager = codexRuns,
): Promise<void> {
  app.get("/codex/defaults", async () => ({
    codexBin: resolveCodexBin(),
    forbiddenCommands: DEFAULT_FORBIDDEN_COMMANDS,
    maxActions: 40,
  }));

  app.post("/codex/demo-repo", async (_req, reply) => {
    try {
      return createDemoRepo();
    } catch (err) {
      return reply.status(500).send({ error: errorMessage(err) });
    }
  });

  app.post("/codex/runs", async (req, reply) => {
    try {
      return await manager.startRun(req.body as never);
    } catch (err) {
      return reply.status(400).send({ error: errorMessage(err) });
    }
  });

  app.get("/codex/runs", async () => ({
    runs: manager
      .listRuns()
      .map(summarizeCodexRun)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
  }));

  app.get("/codex/runs/:runId", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const run = manager.getRun(runId);
    if (!run) return reply.status(404).send({ error: "run not found" });
    return summarizeCodexRun(run);
  });

  app.get("/codex/runs/:runId/checkpoints", async (req) => {
    const { runId } = req.params as { runId: string };
    return {
      runId,
      checkpoints: listCheckpointsForRun(runId).map((c) => ({
        id: c.id,
        runId: c.runId,
        index: c.index,
        label: c.label,
        planStep: c.planStep,
        budgetConsumed: c.budgetConsumed,
        timestamp: c.timestamp,
      })),
    };
  });

  app.post("/codex/runs/:runId/decision", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const decision = (req.body as { decision?: string } | undefined)?.decision;
    if (decision !== "approve" && decision !== "reject") {
      return reply.status(400).send({ error: "decision must be approve or reject" });
    }
    try {
      return { ok: true, run: manager.decide(runId, decision) };
    } catch (err) {
      return reply.status(409).send({ error: errorMessage(err) });
    }
  });

  app.post("/codex/runs/:runId/stop", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    try {
      return { ok: true, run: manager.stopRun(runId) };
    } catch (err) {
      return reply.status(404).send({ error: errorMessage(err) });
    }
  });

  app.post("/codex/hooks/pre", async (req) => {
    const { runId, payload } = hookBody(req.body);
    return manager.handlePreHook(runId, payload);
  });

  app.post("/codex/hooks/post", async (req) => {
    const { runId, payload } = hookBody(req.body);
    return manager.handlePostHook(runId, payload);
  });

  app.get("/codex/actions/:actionId", async (req, reply) => {
    const { actionId } = req.params as { actionId: string };
    const decision = manager.getActionDecision(actionId);
    if (!decision) return reply.status(404).send({ error: "action not found" });
    return decision;
  });
}
