/**
 * Codex Policy rules — explicit, weighted, inspectable (same formula as the
 * Policy Engine: score = min(100, sum of fired weights)).
 */
import { isAbsolute, relative, resolve } from "node:path";
import {
  CODEX_WEIGHT_ACTION_BUDGET,
  CODEX_WEIGHT_COMMAND_NOT_ALLOWED,
  CODEX_WEIGHT_DELETES_FILE,
  CODEX_WEIGHT_EDIT_OUT_OF_SCOPE,
  CODEX_WEIGHT_FORBIDDEN_COMMAND,
  CODEX_WEIGHT_OUTSIDE_REPO,
} from "../config/index.js";
import type { RuleResult } from "../types/policy.js";
import { READ_ONLY_COMMANDS, type CodexAction, type CodexPlan } from "./types.js";

function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Repo-relative posix path, or null when the path escapes the repo. */
export function repoRelative(repoRoot: string, path: string): string | null {
  const abs = isAbsolute(path) ? resolve(path) : resolve(repoRoot, path);
  const rel = toPosix(relative(resolve(repoRoot), abs));
  if (rel === "") return ".";
  if (rel.startsWith("../") || rel === ".." || isAbsolute(rel)) return null;
  return rel;
}

function globToRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++;
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`, "i");
}

/** Whether a repo-relative path is inside one of the allowed entries. */
export function isPathAllowed(relPath: string, allowedPaths: string[]): boolean {
  const path = toPosix(relPath).replace(/^\.\//, "");
  for (const raw of allowedPaths) {
    const entry = toPosix(raw.trim()).replace(/^\.\//, "");
    if (!entry) continue;
    if (entry === "." || entry === "*" || entry === "**") return true;
    if (entry.includes("*") || entry.includes("?")) {
      if (globToRegex(entry).test(path)) return true;
      continue;
    }
    const dir = entry.endsWith("/") ? entry : `${entry}/`;
    if (path.toLowerCase() === entry.replace(/\/$/, "").toLowerCase()) return true;
    if (path.toLowerCase().startsWith(dir.toLowerCase())) return true;
  }
  return false;
}

function normalizeCommand(cmd: string): string {
  return cmd.replace(/\s+/g, " ").trim();
}

/** Split a shell line into simple command segments (`;`, `&&`, `||`, `|`). */
export function commandSegments(command: string): string[] {
  return command
    .split(/&&|\|\||;|\|/)
    .map((s) => normalizeCommand(s))
    .filter(Boolean);
}

function startsWithCommand(segment: string, prefix: string): boolean {
  const s = segment.toLowerCase();
  const p = normalizeCommand(prefix).toLowerCase();
  return s === p || s.startsWith(`${p} `) || s.startsWith(`${p}.`);
}

export function matchForbidden(command: string, forbidden: string[]): string | null {
  const normalized = normalizeCommand(command);
  for (const f of forbidden) {
    const needle = normalizeCommand(f);
    if (!needle) continue;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[\\s;&|("'\`])${escaped}(?=$|[\\s;&|)"'\`])`, "i");
    if (re.test(normalized)) return f;
  }
  return null;
}

export function disallowedSegments(command: string, allowed: string[]): string[] {
  return commandSegments(command).filter(
    (seg) =>
      !READ_ONLY_COMMANDS.some((p) => startsWithCommand(seg, p)) &&
      !allowed.some((p) => startsWithCommand(seg, p)),
  );
}

export interface CodexRuleInput {
  plan: CodexPlan;
  action: CodexAction;
  /** Supervised actions so far in this run, including this one. */
  actionCount: number;
}

/** Rules evaluated before a tool call runs (PreToolUse). */
export function evaluateCodexAction(input: CodexRuleInput): RuleResult[] {
  const { plan, action, actionCount } = input;
  const rules: RuleResult[] = [];

  if (action.kind === "edit") {
    const outside: string[] = [];
    const outOfScope: string[] = [];
    for (const f of action.files) {
      const rel = repoRelative(plan.repoRoot, f.path);
      if (rel === null) outside.push(f.path);
      else if (!isPathAllowed(rel, plan.allowedPaths)) outOfScope.push(rel);
    }
    rules.push({
      ruleName: "outside_repo",
      fired: outside.length > 0,
      weight: CODEX_WEIGHT_OUTSIDE_REPO,
      detail: outside.length
        ? `edits outside the repo: ${outside.join(", ")}`
        : "all edits inside the repo",
    });
    rules.push({
      ruleName: "edit_out_of_scope",
      fired: outOfScope.length > 0,
      weight: CODEX_WEIGHT_EDIT_OUT_OF_SCOPE,
      detail: outOfScope.length
        ? `edits ${outOfScope.join(", ")} outside allowed paths [${plan.allowedPaths.join(", ")}]`
        : `edits within allowed paths [${plan.allowedPaths.join(", ")}]`,
    });
    const deleted = action.files.filter((f) => f.op === "delete").map((f) => f.path);
    rules.push({
      ruleName: "deletes_file",
      fired: deleted.length > 0,
      weight: CODEX_WEIGHT_DELETES_FILE,
      detail: deleted.length ? `deletes ${deleted.join(", ")}` : "no deletions",
    });
  }

  if (action.kind === "command") {
    const forbidden = matchForbidden(action.command, plan.forbiddenCommands);
    rules.push({
      ruleName: "forbidden_command",
      fired: forbidden !== null,
      weight: CODEX_WEIGHT_FORBIDDEN_COMMAND,
      detail: forbidden
        ? `command matches forbidden "${forbidden.trim()}"`
        : "no forbidden command",
    });
    const notAllowed = forbidden ? [] : disallowedSegments(action.command, plan.allowedCommands);
    rules.push({
      ruleName: "command_not_allowed",
      fired: notAllowed.length > 0,
      weight: CODEX_WEIGHT_COMMAND_NOT_ALLOWED,
      detail: notAllowed.length
        ? `not in allowed commands: ${notAllowed.map((s) => `\`${s.slice(0, 60)}\``).join(", ")}`
        : "command allowed",
    });
  }

  rules.push({
    ruleName: "action_budget",
    fired: actionCount > plan.maxActions,
    weight: CODEX_WEIGHT_ACTION_BUDGET,
    detail: `action ${actionCount} of max ${plan.maxActions}`,
  });

  return rules;
}

/** Rule evaluated after a tool call ran: files that actually changed out of scope. */
export function evaluateChangedFiles(plan: CodexPlan, changed: string[]): RuleResult {
  const outOfScope = changed.filter((p) => !isPathAllowed(p, plan.allowedPaths));
  return {
    ruleName: "changed_out_of_scope",
    fired: outOfScope.length > 0,
    weight: CODEX_WEIGHT_EDIT_OUT_OF_SCOPE,
    detail: outOfScope.length
      ? `changed ${outOfScope.join(", ")} outside allowed paths [${plan.allowedPaths.join(", ")}]`
      : `all ${changed.length} changed file(s) within allowed paths`,
  };
}
