#!/usr/bin/env node
/**
 * Codex CLI hook → Nights Watch.
 * Usage (set by the backend launcher): node codex-hook.mjs <pre|post> <runId> <baseUrl>
 * Reads the hook payload on stdin, asks the backend for a decision, waits
 * while an action is paused for a human, then prints Codex hook JSON.
 * Fails open (lets the tool run) when the backend is unreachable.
 */
const [, , event = "pre", runId = "", baseUrl = "http://127.0.0.1:3001"] = process.argv;
const POLL_MS = 1000;
const MAX_WAIT_MS = 570_000;

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(data));
  });
}

async function json(url, init) {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return res.json();
}

function emit(obj) {
  if (obj) process.stdout.write(`${JSON.stringify(obj)}\n`);
  process.exit(0);
}

function toCodexOutput(decision) {
  switch (decision?.decision) {
    case "deny":
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: decision.reason,
        },
      };
    case "block":
      return { decision: "block", reason: decision.reason };
    case "allow":
    case "continue":
      return decision.systemMessage ? { systemMessage: decision.systemMessage } : null;
    default:
      return null;
  }
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { raw };
  }
  const base = baseUrl.replace(/\/$/, "");
  let decision = await json(`${base}/codex/hooks/${event === "post" ? "post" : "pre"}`, {
    method: "POST",
    body: JSON.stringify({ runId, payload }),
  });
  const started = Date.now();
  while (decision?.decision === "pending") {
    if (Date.now() - started > MAX_WAIT_MS) {
      decision =
        event === "post"
          ? { decision: "block", reason: "Nights Watch approval timed out." }
          : { decision: "deny", reason: "Nights Watch approval timed out." };
      break;
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
    try {
      decision = await json(`${base}/codex/actions/${decision.actionId}`, { method: "GET" });
    } catch {
      // transient; keep polling
    }
  }
  emit(toCodexOutput(decision));
}

main().catch((err) => {
  emit({ systemMessage: `Nights Watch hook unavailable (${err?.message ?? err}); action not supervised.` });
});
