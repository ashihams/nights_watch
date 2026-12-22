/**
 * Normalize Codex hook payloads (PreToolUse / PostToolUse) into CodexAction.
 */
import { isAbsolute, relative, resolve } from "node:path";
import type { CodexAction } from "./types.js";

export interface HookPayload {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_use_id?: string;
  tool_input?: unknown;
  tool_response?: unknown;
}

const PATCH_FILE_LINE =
  /^\*\*\* (Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/;

/** Files touched by an apply_patch envelope. */
export function parsePatchFiles(
  patch: string,
): Array<{ path: string; op: "add" | "update" | "delete" | "move" }> {
  const files: Array<{ path: string; op: "add" | "update" | "delete" | "move" }> = [];
  for (const line of patch.split(/\r?\n/)) {
    const m = PATCH_FILE_LINE.exec(line.trim());
    if (!m) continue;
    if (m[3]) {
      files.push({ path: m[3].trim(), op: "move" });
    } else {
      const op = m[1]!.toLowerCase() as "add" | "update" | "delete";
      files.push({ path: m[2]!.trim(), op });
    }
  }
  return files;
}

function commandText(input: unknown): string {
  if (typeof input === "string") return input;
  if (input && typeof input === "object") {
    const cmd = (input as Record<string, unknown>).command;
    if (typeof cmd === "string") return cmd;
    if (Array.isArray(cmd)) return cmd.map(String).join(" ");
  }
  return JSON.stringify(input ?? "");
}

/** Tools Nights Watch scores; everything else (update_plan, …) passes through. */
export function isSupervisedTool(toolName: string): boolean {
  return toolName === "Bash" || toolName === "apply_patch" || toolName.startsWith("mcp__");
}

export function toCodexAction(payload: HookPayload): CodexAction {
  const toolName = payload.tool_name ?? "unknown";
  const toolUseId = payload.tool_use_id ?? `tool-${Date.now()}`;
  const text = commandText(payload.tool_input);
  if (toolName === "apply_patch") {
    return { kind: "edit", toolName, toolUseId, files: parsePatchFiles(text), raw: text };
  }
  if (toolName === "Bash") {
    return { kind: "command", toolName, toolUseId, command: text.trim() };
  }
  return { kind: "tool", toolName, toolUseId, raw: text };
}

function displayPath(path: string, repoRoot?: string): string {
  if (!repoRoot) return path;
  const rel = relative(resolve(repoRoot), resolve(repoRoot, path)).replace(/\\/g, "/");
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
}

/** Short human label for feeds and the timeline. */
export function describeAction(action: CodexAction, repoRoot?: string): string {
  switch (action.kind) {
    case "edit": {
      const files = action.files.map((f) => `${f.op} ${displayPath(f.path, repoRoot)}`).join(", ");
      return `edit ${files || "(no files)"}`;
    }
    case "command":
      return `run \`${action.command.length > 120 ? `${action.command.slice(0, 117)}...` : action.command}\``;
    case "tool":
      return `call ${action.toolName}`;
  }
}
