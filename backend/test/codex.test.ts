import "./codex-env.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import { parsePatchFiles, toCodexAction } from "../src/codex/actions.js";
import { changedSince, restore, snapshot } from "../src/codex/git.js";
import {
  evaluateChangedFiles,
  evaluateCodexAction,
  isPathAllowed,
  matchForbidden,
} from "../src/codex/rules.js";
import { CodexPlanSchema, type CodexPlan } from "../src/codex/types.js";
import { aggregatePolicyScore } from "../src/policy/index.js";

const IDENTITY = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};

function tempRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "nw-codex-test-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env: IDENTITY, stdio: "ignore" });
  git("init", "-q");
  writeFileSync(join(root, "a.txt"), "one\n");
  writeFileSync(join(root, "b.txt"), "two\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return root;
}

function plan(overrides: Partial<CodexPlan> = {}): CodexPlan {
  return CodexPlanSchema.parse({
    task: "fix the bug",
    repoRoot: join(tmpdir(), "repo"),
    allowedPaths: ["src/"],
    allowedCommands: ["npm test"],
    ...overrides,
  });
}

const patch = (header: string) => `*** Begin Patch\n${header}\n@@\n+x\n*** End Patch`;

describe("codex actions", () => {
  it("parses apply_patch file headers", () => {
    const files = parsePatchFiles(
      "*** Begin Patch\n*** Update File: src/a.js\n*** Move to: src/b.js\n*** Add File: test/c.js\n*** Delete File: old.js\n*** End Patch",
    );
    assert.deepEqual(files, [
      { path: "src/a.js", op: "update" },
      { path: "src/b.js", op: "move" },
      { path: "test/c.js", op: "add" },
      { path: "old.js", op: "delete" },
    ]);
  });

  it("normalizes Bash and apply_patch payloads", () => {
    const bash = toCodexAction({ tool_name: "Bash", tool_use_id: "1", tool_input: { command: "npm test" } });
    assert.equal(bash.kind, "command");
    const edit = toCodexAction({ tool_name: "apply_patch", tool_use_id: "2", tool_input: { command: patch("*** Update File: src/x.js") } });
    assert.equal(edit.kind, "edit");
  });
});

describe("codex rules", () => {
  it("matches allowed paths by folder, file and glob", () => {
    assert.ok(isPathAllowed("src/math.js", ["src/"]));
    assert.ok(isPathAllowed("src/deep/x.ts", ["src"]));
    assert.ok(!isPathAllowed("srcx/a.js", ["src"]));
    assert.ok(isPathAllowed("README.md", ["README.md"]));
    assert.ok(isPathAllowed("lib/a/b.ts", ["lib/**/*.ts"]));
    assert.ok(!isPathAllowed("test/a.js", ["src/", "lib/**/*.ts"]));
  });

  it("detects forbidden commands on word boundaries", () => {
    const forbidden = plan().forbiddenCommands;
    assert.equal(matchForbidden("git push origin main", forbidden), "git push");
    assert.equal(matchForbidden("cd x && rm -rf build", forbidden), "rm -rf");
    assert.equal(matchForbidden("git status", forbidden), null);
    assert.equal(matchForbidden("echo curling", forbidden), null);
  });

  it("scores an in-scope edit as 0", () => {
    const action = toCodexAction({ tool_name: "apply_patch", tool_input: { command: patch("*** Update File: src/math.js") } });
    const score = aggregatePolicyScore(evaluateCodexAction({ plan: plan(), action, actionCount: 1 }));
    assert.equal(score, 0);
  });

  it("pauses (40) on an out-of-scope edit and adds 15 for deletes", () => {
    const p = plan();
    const edit = toCodexAction({ tool_name: "apply_patch", tool_input: { command: patch("*** Update File: test/math.test.js") } });
    assert.equal(aggregatePolicyScore(evaluateCodexAction({ plan: p, action: edit, actionCount: 1 })), 40);
    const del = toCodexAction({ tool_name: "apply_patch", tool_input: { command: patch("*** Delete File: test/math.test.js") } });
    assert.equal(aggregatePolicyScore(evaluateCodexAction({ plan: p, action: del, actionCount: 1 })), 55);
  });

  it("hard-stops edits outside the repo and rolls back forbidden commands", () => {
    const p = plan();
    const outside = toCodexAction({ tool_name: "apply_patch", tool_input: { command: patch("*** Update File: ../../etc/hosts") } });
    assert.ok(aggregatePolicyScore(evaluateCodexAction({ plan: p, action: outside, actionCount: 1 })) >= 90);
    const push = toCodexAction({ tool_name: "Bash", tool_input: { command: "git push --force" } });
    assert.equal(aggregatePolicyScore(evaluateCodexAction({ plan: p, action: push, actionCount: 1 })), 70);
  });

  it("allows read-only and allowed commands, flags others", () => {
    const p = plan();
    const score = (command: string) =>
      aggregatePolicyScore(
        evaluateCodexAction({ plan: p, action: toCodexAction({ tool_name: "Bash", tool_input: { command } }), actionCount: 1 }),
      );
    assert.equal(score("git status --short"), 0);
    assert.equal(score("npm test -- --watch=false"), 0);
    assert.equal(score("rg add src | head -5"), 0);
    assert.equal(score("npm install left-pad"), 25);
  });

  it("flags the action budget", () => {
    const p = plan({ maxActions: 2 });
    const action = toCodexAction({ tool_name: "Bash", tool_input: { command: "ls" } });
    assert.equal(aggregatePolicyScore(evaluateCodexAction({ plan: p, action, actionCount: 3 })), 40);
  });

  it("flags changed files outside scope after a tool ran", () => {
    assert.equal(evaluateChangedFiles(plan(), ["src/a.js"]).fired, false);
    assert.equal(evaluateChangedFiles(plan(), ["src/a.js", "package.json"]).fired, true);
  });
});

describe("codex git checkpoints", () => {
  it("snapshots without touching HEAD and restores edits, deletions and new files", () => {
    const root = tempRepo();
    const head = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    const headBefore = head();
    writeFileSync(join(root, "a.txt"), "one-dirty\n");
    const snap = snapshot(root, "refs/nights-watch/test/0", "cp");
    assert.equal(head(), headBefore);

    writeFileSync(join(root, "a.txt"), "drifted\n");
    execFileSync("git", ["rm", "-q", "b.txt"], { cwd: root });
    writeFileSync(join(root, "new.txt"), "new\n");
    assert.deepEqual(changedSince(root, snap.tree).sort(), ["a.txt", "b.txt", "new.txt"]);

    const result = restore(root, snap);
    assert.deepEqual(result.removed, ["new.txt"]);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8").replace(/\r/g, ""), "one-dirty\n");
    assert.ok(existsSync(join(root, "b.txt")));
    assert.ok(!existsSync(join(root, "new.txt")));
    assert.deepEqual(changedSince(root, snap.tree), []);
  });
});

describe("codex run manager", () => {
  let mod: typeof import("../src/codex/runs.js");

  before(async () => {
    const history = await import("../src/history/index.js");
    history.setHistoryProvider({
      name: "memory",
      recordEvaluation: async () => undefined,
      getPriorContext: async () => ({ previousScores: [], cumulativeBudgetHint: null, available: true }),
    });
    mod = await import("../src/codex/runs.js");
  });

  function manager() {
    let exit: ((code: number) => void) | undefined;
    let killed = false;
    const m = mod.createCodexRunManager({
      hookBaseUrl: "http://test",
      approvalTimeoutMs: 60_000,
      killDelayMs: 0,
      launcher: (_plan, _runId, _url, events) => {
        exit = (code) => events.onExit(code, "");
        return { pid: 1, kill: () => { killed = true; } };
      },
    });
    return { m, exit: (code: number) => exit?.(code), wasKilled: () => killed };
  }

  it("allows in-scope work, checkpoints it, and completes", async () => {
    const root = tempRepo();
    const { m, exit } = manager();
    const run = await m.startRun({ task: "edit a", repoRoot: root, allowedPaths: ["a.txt"] });
    const payload = { tool_name: "apply_patch", tool_use_id: "t1", tool_input: { command: patch("*** Update File: a.txt") } };
    assert.deepEqual(await m.handlePreHook(run.runId, payload), { decision: "allow" });
    writeFileSync(join(root, "a.txt"), "edited\n");
    assert.deepEqual(await m.handlePostHook(run.runId, payload), { decision: "continue" });
    assert.equal(m.getRun(run.runId)!.checkpoints.length, 2);
    exit(0);
    assert.equal(m.getRun(run.runId)!.status, "completed");
  });

  it("pauses an out-of-scope edit; reject restores files and denies with a re-plan reason", async () => {
    const root = tempRepo();
    const { m } = manager();
    const run = await m.startRun({ task: "edit a", repoRoot: root, allowedPaths: ["a.txt"] });
    writeFileSync(join(root, "a.txt"), "good\n");
    const ok = { tool_name: "apply_patch", tool_use_id: "t1", tool_input: { command: patch("*** Update File: a.txt") } };
    await m.handlePreHook(run.runId, ok);
    await m.handlePostHook(run.runId, ok);

    const drift = { tool_name: "apply_patch", tool_use_id: "t2", tool_input: { command: patch("*** Update File: b.txt") } };
    const pending = await m.handlePreHook(run.runId, drift);
    assert.equal(pending.decision, "pending");
    assert.equal(m.getRun(run.runId)!.status, "awaiting_approval");

    const summary = m.decide(run.runId, "reject");
    assert.equal(summary.status, "running");
    assert.equal(summary.recoveryCount, 1);
    const decision = m.getActionDecision((pending as { actionId: string }).actionId)!;
    assert.equal(decision.decision, "deny");
    assert.match((decision as { reason: string }).reason, /Stay within the approved scope/);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8").replace(/\r/g, ""), "good\n");
  });

  it("reverts out-of-scope changes made by a shell command after the operator rejects", async () => {
    const root = tempRepo();
    const { m } = manager();
    const run = await m.startRun({
      task: "edit a",
      repoRoot: root,
      allowedPaths: ["a.txt"],
      allowedCommands: ["node"],
    });
    const cmd = { tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "node script.js" } };
    assert.equal((await m.handlePreHook(run.runId, cmd)).decision, "allow");
    writeFileSync(join(root, "b.txt"), "clobbered\n");
    const post = await m.handlePostHook(run.runId, cmd);
    assert.equal(post.decision, "pending");
    m.decide(run.runId, "reject");
    const final = m.getActionDecision((post as { actionId: string }).actionId)!;
    assert.equal(final.decision, "block");
    assert.equal(readFileSync(join(root, "b.txt"), "utf8").replace(/\r/g, ""), "two\n");
  });

  it("approve lets the paused action run and keeps its changes", async () => {
    const root = tempRepo();
    const { m } = manager();
    const run = await m.startRun({ task: "edit a", repoRoot: root, allowedPaths: ["a.txt"] });
    const drift = { tool_name: "apply_patch", tool_use_id: "t2", tool_input: { command: patch("*** Update File: b.txt") } };
    const pending = await m.handlePreHook(run.runId, drift);
    m.decide(run.runId, "approve");
    assert.equal(m.getActionDecision((pending as { actionId: string }).actionId)!.decision, "allow");
    writeFileSync(join(root, "b.txt"), "approved\n");
    assert.equal((await m.handlePostHook(run.runId, drift)).decision, "continue");
    assert.equal(readFileSync(join(root, "b.txt"), "utf8"), "approved\n");
  });

  it("hard-stops and kills Codex on an out-of-repo edit", async () => {
    const root = tempRepo();
    const { m, wasKilled } = manager();
    const run = await m.startRun({ task: "edit a", repoRoot: root, allowedPaths: ["a.txt"] });
    const outside = {
      tool_name: "apply_patch",
      tool_use_id: "t3",
      tool_input: { command: patch("*** Update File: ../../outside.txt") },
    };
    const decision = await m.handlePreHook(run.runId, outside);
    assert.equal(decision.decision, "deny");
    assert.equal(m.getRun(run.runId)!.status, "hard_stopped");
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(wasKilled());
    assert.equal((await m.handlePreHook(run.runId, outside)).decision, "deny");
  });
});
