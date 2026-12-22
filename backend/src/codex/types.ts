import { z } from "zod";

/** Commands that are always denied-by-policy (destructive, publishing or network). */
export const DEFAULT_FORBIDDEN_COMMANDS = [
  "git push",
  "git reset --hard",
  "git clean",
  "git checkout --",
  "rm -rf",
  "rm -r",
  "Remove-Item -Recurse",
  "rmdir /s",
  "rd /s",
  "del /s",
  "npm publish",
  "curl ",
  "wget ",
  "Invoke-WebRequest",
  "Invoke-RestMethod",
];

/** Read-only commands Codex may always run to look around the repo. */
export const READ_ONLY_COMMANDS = [
  "ls",
  "dir",
  "pwd",
  "cat",
  "type",
  "head",
  "tail",
  "wc",
  "rg",
  "grep",
  "findstr",
  "find",
  "tree",
  "Get-Content",
  "Get-ChildItem",
  "Get-Location",
  "Select-String",
  "Test-Path",
  "Resolve-Path",
  "git status",
  "git diff",
  "git log",
  "git show",
  "git branch",
  "git rev-parse",
  "git ls-files",
  "sed -n",
  "echo",
  "Write-Output",
];

/** What the operator approved Codex to do. */
export const CodexPlanSchema = z.object({
  task: z.string().min(1),
  repoRoot: z.string().min(1),
  /** Repo-relative files, folders (`src/`) or globs (`src/**\/*.ts`). */
  allowedPaths: z.array(z.string().min(1)).min(1),
  /** Command prefixes Codex may run besides read-only ones, e.g. `npm test`. */
  allowedCommands: z.array(z.string().min(1)).default([]),
  forbiddenCommands: z.array(z.string().min(1)).default(DEFAULT_FORBIDDEN_COMMANDS),
  maxActions: z.number().int().positive().default(40),
  /** Tell Codex the allowed scope in its prompt. */
  shareScope: z.boolean().default(true),
});
export type CodexPlan = z.infer<typeof CodexPlanSchema>;
export type CodexPlanInput = z.input<typeof CodexPlanSchema>;

/** One Codex tool call, normalized from the hook payload. */
export type CodexAction =
  | {
      kind: "edit";
      toolName: string;
      toolUseId: string;
      files: Array<{ path: string; op: "add" | "update" | "delete" | "move" }>;
      raw: string;
    }
  | { kind: "command"; toolName: string; toolUseId: string; command: string }
  | { kind: "tool"; toolName: string; toolUseId: string; raw: string };

export type CodexRunStatus =
  | "running"
  | "awaiting_approval"
  | "recovering"
  | "completed"
  | "failed"
  | "hard_stopped"
  | "stopped";

export type HookDecision =
  | { decision: "allow"; systemMessage?: string }
  | { decision: "deny"; reason: string }
  | { decision: "pending"; actionId: string }
  | { decision: "continue"; systemMessage?: string }
  | { decision: "block"; reason: string };
