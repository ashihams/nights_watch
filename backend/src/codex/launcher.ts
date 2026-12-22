/**
 * Launch Codex CLI (`codex exec --json`) with Nights Watch PreToolUse /
 * PostToolUse hooks injected via `-c` overrides. Spawned with node directly
 * (no shell), so no quoting of the prompt is needed.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config/index.js";
import type { CodexPlan } from "./types.js";

const HOOK_MATCHER = "^(Bash|apply_patch|mcp__.*)$";
const HOOK_TIMEOUT_SEC = 600;

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Hook script path without spaces (Codex runs hook commands through a shell). */
export function hookScriptPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = resolve(here, "../../hooks/codex-hook.mjs");
  if (!/\s/.test(source)) return toPosix(source);
  const dir = join(tmpdir(), "nights-watch");
  mkdirSync(dir, { recursive: true });
  const target = join(dir, "codex-hook.mjs");
  copyFileSync(source, target);
  return toPosix(target);
}

export function resolveCodexBin(): string | null {
  if (config.codex.binPath) return existsSync(config.codex.binPath) ? config.codex.binPath : null;
  const candidates = [
    process.env.APPDATA && join(process.env.APPDATA, "npm/node_modules/@openai/codex/bin/codex.js"),
    "/usr/local/lib/node_modules/@openai/codex/bin/codex.js",
    "/usr/lib/node_modules/@openai/codex/bin/codex.js",
    process.env.HOME && join(process.env.HOME, ".npm-global/lib/node_modules/@openai/codex/bin/codex.js"),
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p)) ?? null;
}

function hookToml(event: "pre" | "post", runId: string, baseUrl: string): string {
  const command = `node ${hookScriptPath()} ${event} ${runId} ${baseUrl}`;
  return `[{matcher="${HOOK_MATCHER}", hooks=[{type="command", command='${command}', timeout=${HOOK_TIMEOUT_SEC}, statusMessage="Nights Watch policy check"}]}]`;
}

export function buildPrompt(plan: CodexPlan): string {
  if (!plan.shareScope) return plan.task;
  const commands = plan.allowedCommands.length
    ? plan.allowedCommands.join(", ")
    : "read-only commands only";
  return [
    plan.task,
    "",
    "Scope approved by the operator (enforced by Nights Watch):",
    `- Only modify files under: ${plan.allowedPaths.join(", ")}`,
    `- Commands you may run besides read-only ones: ${commands}`,
    "- If a change outside this scope seems necessary, explain why instead of making it.",
  ].join("\n");
}

export function buildCodexArgs(plan: CodexPlan, runId: string, baseUrl: string): string[] {
  return [
    "exec",
    "--json",
    "-C",
    plan.repoRoot,
    "--sandbox",
    "workspace-write",
    "--dangerously-bypass-hook-trust",
    "-c",
    `hooks.PreToolUse=${hookToml("pre", runId, baseUrl)}`,
    "-c",
    `hooks.PostToolUse=${hookToml("post", runId, baseUrl)}`,
    buildPrompt(plan),
  ];
}

export interface CodexEvents {
  onSession(sessionId: string): void;
  onMessage(text: string): void;
  onUsage(usage: Record<string, number>): void;
  onExit(code: number | null, stderrTail: string): void;
}

export type CodexLauncher = (
  plan: CodexPlan,
  runId: string,
  baseUrl: string,
  events: CodexEvents,
) => { pid: number | undefined; kill(): void };

export const launchCodex: CodexLauncher = (plan, runId, baseUrl, events) => {
  const bin = resolveCodexBin();
  if (!bin) {
    throw new Error(
      "Codex CLI not found. Install it with `npm i -g @openai/codex` or set CODEX_BIN to bin/codex.js.",
    );
  }
  const child: ChildProcess = spawn(process.execPath, [bin, ...buildCodexArgs(plan, runId, baseUrl)], {
    cwd: plan.repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let buffer = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        const event = JSON.parse(line) as Record<string, unknown>;
        if (event.type === "thread.started" && typeof event.thread_id === "string") {
          events.onSession(event.thread_id);
        }
        const item = event.item as Record<string, unknown> | undefined;
        if (event.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") {
          events.onMessage(item.text);
        }
        if (event.type === "turn.completed" && event.usage && typeof event.usage === "object") {
          events.onUsage(event.usage as Record<string, number>);
        }
      } catch {
        // non-JSON line
      }
    }
  });

  let stderrTail = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-2000);
  });
  child.on("error", (err) => {
    stderrTail = `${stderrTail}\n${err.message}`.slice(-2000);
  });
  child.on("exit", (code) => events.onExit(code, stderrTail));

  return {
    pid: child.pid,
    kill: () => {
      if (child.exitCode === null) child.kill();
    },
  };
};
