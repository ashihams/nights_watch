import { apiUrl } from "./endpoints";
import type {
  CheckpointRow,
  CodexDefaults,
  CodexPlanInput,
  CodexRunSummary,
  ExplanationEvent,
  RecoveryMetrics,
  RunSummary,
  Thresholds,
} from "./types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const url = apiUrl(path);
  const res = await fetch(url, {
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${url} → ${res.status}: ${text}`);
  }
  return text ? (JSON.parse(text) as T) : ({} as T);
}

export function startDemo(input: {
  injectDrift: boolean;
  task?: string;
}): Promise<RunSummary> {
  return request<RunSummary>("/runs/demo", {
    method: "POST",
    body: JSON.stringify({
      injectDrift: input.injectDrift,
      task:
        input.task ??
        "Find and book a flight from SFO to LAX under $400",
    }),
  });
}

export function listRuns(): Promise<{ runs: RunSummary[] }> {
  return request("/runs");
}

export function getRun(runId: string): Promise<RunSummary> {
  return request(`/runs/${runId}`);
}

export function getCheckpoints(
  runId: string,
): Promise<{ runId: string; checkpoints: CheckpointRow[] }> {
  return request(`/runs/${runId}/checkpoints`);
}

export function getExplanations(): Promise<{
  explanations: ExplanationEvent[];
}> {
  return request("/explanations");
}

export function getThresholds(): Promise<Thresholds> {
  return request("/config/thresholds");
}

export function getRecoveryMetrics(): Promise<RecoveryMetrics> {
  return request("/metrics/recovery");
}

export function submitDecision(
  runId: string,
  decision: "approve" | "reject",
): Promise<{ ok: boolean; run: RunSummary }> {
  return request(`/runs/${runId}/decision`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
}

export function getCodexDefaults(): Promise<CodexDefaults> {
  return request("/codex/defaults");
}

export function createCodexDemoRepo(): Promise<{ repoRoot: string; plan: CodexPlanInput }> {
  return request("/codex/demo-repo", { method: "POST", body: "{}" });
}

export function startCodexRun(plan: CodexPlanInput): Promise<CodexRunSummary> {
  return request("/codex/runs", { method: "POST", body: JSON.stringify(plan) });
}

export function listCodexRuns(): Promise<{ runs: CodexRunSummary[] }> {
  return request("/codex/runs");
}

export function getCodexRun(runId: string): Promise<CodexRunSummary> {
  return request(`/codex/runs/${runId}`);
}

export function getCodexCheckpoints(
  runId: string,
): Promise<{ runId: string; checkpoints: CheckpointRow[] }> {
  return request(`/codex/runs/${runId}/checkpoints`);
}

export function submitCodexDecision(
  runId: string,
  decision: "approve" | "reject",
): Promise<{ ok: boolean; run: CodexRunSummary }> {
  return request(`/codex/runs/${runId}/decision`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
}

export function stopCodexRun(runId: string): Promise<{ ok: boolean; run: CodexRunSummary }> {
  return request(`/codex/runs/${runId}/stop`, { method: "POST", body: "{}" });
}
