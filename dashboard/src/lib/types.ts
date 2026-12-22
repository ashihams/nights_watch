export type RunStatus =
  | "running"
  | "paused"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "hard_stopped"
  | "recovering";

export type HumanDecision = "approve" | "reject";

export type PolicyEvalPoint = {
  stepId: string;
  score: number;
  checkpointId: string;
  fired: string[];
  timestamp: string;
};

export type RunSummary = {
  runId: string;
  task: string;
  status: RunStatus;
  planSource: "llm" | "deterministic_fallback";
  plan: {
    goal: string;
    maxBudget: number;
    origin?: string;
    destination?: string;
  };
  completedSteps: string[];
  budgetConsumed: number;
  checkpointIds: string[];
  lastPolicyScore: number;
  recoveryCount: number;
  recovered: boolean;
  lastRecoveryDetail?: string;
  lastRecoveryDurationMs?: number;
  lastRestoredCheckpointId?: string;
  lastExplanation?: {
    text: string;
    contextSource: string;
    contextOk: boolean;
    source: string;
  };
  awaitingApproval?: boolean;
  pendingApproval?: { stepId: string; score: number } | null;
  lastHumanDecision?: HumanDecision;
  policyEvaluations: PolicyEvalPoint[];
  startedAt: string;
};

export type CheckpointRow = {
  id: string;
  runId: string;
  index: number;
  label: string;
  planStep: string;
  budgetConsumed: number;
  timestamp: string;
};

export type ExplanationEvent = {
  type: "explanation";
  runId: string;
  stepId: string;
  score: number;
  text: string;
  contextSource: string;
  contextOk: boolean;
  timestamp: string;
};

export type CheckpointEvent = {
  type: "checkpoint";
  runId: string;
  checkpointId: string;
  label: string;
  index: number;
  timestamp: string;
};

export type Thresholds = {
  pause: number;
  rollback: number;
  hardStop: number;
};

export type CodexRunStatus =
  | "running"
  | "awaiting_approval"
  | "recovering"
  | "completed"
  | "failed"
  | "hard_stopped"
  | "stopped";

export type CodexEvalPoint = PolicyEvalPoint & { description: string };

export type CodexPendingAction = {
  actionId: string;
  stepId: string;
  phase: "pre" | "post";
  score: number;
  description: string;
  detail: string;
  fired: { ruleName: string; weight: number; detail: string }[];
};

export type CodexRunSummary = {
  mode: "codex";
  runId: string;
  task: string;
  status: CodexRunStatus;
  repoRoot: string;
  allowedPaths: string[];
  allowedCommands: string[];
  maxActions: number;
  shareScope: boolean;
  actionCount: number;
  sessionId: string | null;
  checkpointIds: string[];
  lastPolicyScore: number;
  recoveryCount: number;
  recovered: boolean;
  lastRecoveryDetail?: string;
  lastRestoredCheckpointId?: string;
  lastExplanation?: { text: string; contextSource: string; contextOk: boolean; source: string };
  awaitingApproval: boolean;
  pendingApproval: CodexPendingAction | null;
  lastHumanDecision?: HumanDecision;
  policyEvaluations: CodexEvalPoint[];
  lastMessage: string | null;
  exitCode: number | null;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
};

export type CodexPlanInput = {
  task: string;
  repoRoot: string;
  allowedPaths: string[];
  allowedCommands: string[];
  maxActions: number;
  shareScope: boolean;
};

export type CodexDefaults = {
  codexBin: string | null;
  forbiddenCommands: string[];
  maxActions: number;
};

export type RecoveryMetrics = {
  recoveryAttempts: number;
  rollbackSuccesses: number;
  rollbackSuccessRate: number | null;
  recoveredExecutions: number;
  note: string;
};
