/**
 * Git-backed file checkpoints for Codex runs.
 * Snapshots use a temporary index, so the user's branch, index and stash are
 * never touched. Each snapshot is kept alive under refs/nights-watch/<runId>/.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Nights Watch",
  GIT_AUTHOR_EMAIL: "nights-watch@localhost",
  GIT_COMMITTER_NAME: "Nights Watch",
  GIT_COMMITTER_EMAIL: "nights-watch@localhost",
};

function git(repoRoot: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, {
    cwd: repoRoot,
    env: { ...process.env, ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

export function isGitRepo(repoRoot: string): boolean {
  try {
    return git(repoRoot, ["rev-parse", "--is-inside-work-tree"]) === "true";
  } catch {
    return false;
  }
}

export function repoTopLevel(repoRoot: string): string {
  return git(repoRoot, ["rev-parse", "--show-toplevel"]);
}

function hasHead(repoRoot: string): boolean {
  try {
    git(repoRoot, ["rev-parse", "--verify", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

/** Tree object for the current working tree (tracked + untracked, honoring .gitignore). */
export function worktreeTree(repoRoot: string): string {
  const index = join(tmpdir(), `nights-watch-index-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    if (hasHead(repoRoot)) git(repoRoot, ["read-tree", "HEAD"], env);
    git(repoRoot, ["add", "-A"], env);
    return git(repoRoot, ["write-tree"], env);
  } finally {
    rmSync(index, { force: true });
  }
}

export interface GitSnapshot {
  sha: string;
  tree: string;
}

/** Commit the working tree to a hidden ref without touching HEAD or the index. */
export function snapshot(repoRoot: string, ref: string, message: string): GitSnapshot {
  const tree = worktreeTree(repoRoot);
  const parent = hasHead(repoRoot) ? ["-p", "HEAD"] : [];
  const sha = git(repoRoot, ["commit-tree", tree, ...parent, "-m", message], IDENTITY);
  git(repoRoot, ["update-ref", ref, sha]);
  return { sha, tree };
}

/** Repo-relative paths that differ between a checkpoint tree and the working tree now. */
export function changedSince(repoRoot: string, tree: string): string[] {
  const current = worktreeTree(repoRoot);
  if (current === tree) return [];
  const out = git(repoRoot, ["diff", "--name-only", "--no-renames", tree, current]);
  return out ? out.split(/\r?\n/).filter(Boolean) : [];
}

export interface RestoreResult {
  restored: string[];
  removed: string[];
}

/** Put the working tree back to a checkpoint: restore changed/deleted files, remove new ones. */
export function restore(repoRoot: string, snap: GitSnapshot): RestoreResult {
  const current = worktreeTree(repoRoot);
  if (current === snap.tree) return { restored: [], removed: [] };
  const out = git(repoRoot, ["diff", "--name-status", "--no-renames", snap.tree, current]);
  const restored: string[] = [];
  const removed: string[] = [];
  for (const line of out.split(/\r?\n/).filter(Boolean)) {
    const [status, ...rest] = line.split("\t");
    const path = rest.join("\t");
    if (status === "A") removed.push(path);
    else restored.push(path);
  }
  for (const path of removed) rmSync(join(repoRoot, path), { force: true });
  if (restored.length > 0) {
    git(repoRoot, ["restore", `--source=${snap.sha}`, "--worktree", "--", ...restored]);
  }
  return { restored, removed };
}
