/**
 * Shared OpenTelemetry helpers for Nights Watch.
 * Every span/metric emission in the backend must go through this module —
 * do not scatter raw OTel SDK calls across other packages.
 */
import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { Resource } from "@opentelemetry/resources";
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";
import {
  context,
  trace,
  metrics,
  SpanStatusCode,
  ROOT_CONTEXT,
  diag,
  DiagLogLevel,
  type Span,
  type SpanContext,
  type Tracer,
  type Meter,
  type Gauge,
  type Counter,
  type Histogram,
} from "@opentelemetry/api";
import { config } from "../config/index.js";

let sdk: NodeSDK | null = null;
let initialized = false;
let policyScoreGauge: Gauge | null = null;
let recoveryAttemptsCounter: Counter | null = null;
let rollbackSuccessCounter: Counter | null = null;
let rollbackFailCounter: Counter | null = null;
let recoveredExecutionsCounter: Counter | null = null;
let recoveryDurationHistogram: Histogram | null = null;
let falsePositiveNumerator: Counter | null = null;
let falsePositiveDenominator: Counter | null = null;

function parseOtelHeaders(raw: string): Record<string, string> {
  if (!raw.trim()) return {};
  const headers: Record<string, string> = {};
  for (const part of raw.split(",")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) headers[key] = value;
  }
  return headers;
}

const EXPORT_TIMEOUT_MS = 3_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;

/** Reports the first export failure once; the run never depends on the collector. */
function installExportErrorLogger(): void {
  let reported = false;
  const report = (message: string, ...args: unknown[]) => {
    if (reported) return;
    reported = true;
    const detail = [message, ...args.map(String)].join(" ").slice(0, 300);
    console.warn(
      `[otel] export failed (collector unreachable?) — continuing without it; further errors suppressed: ${detail}`,
    );
  };
  diag.setLogger(
    {
      error: report,
      warn: () => undefined,
      info: () => undefined,
      debug: () => undefined,
      verbose: () => undefined,
    },
    DiagLogLevel.ERROR,
  );
}

export interface InitOtelOptions {
  /** OTLP HTTP base URL; defaults to OTEL_EXPORTER_OTLP_ENDPOINT. Empty disables export. */
  endpoint?: string;
}

export function isOtelEnabled(): boolean {
  return sdk !== null;
}

/**
 * Start the OTel Node SDK (traces + metrics → any OTLP HTTP collector) when an
 * endpoint is configured. Without one, the OTel API stays a no-op. Safe to call once.
 * Returns whether export is enabled.
 */
export function initOtel(options: InitOtelOptions = {}): boolean {
  if (initialized) return sdk !== null;
  initialized = true;

  const endpoint = (options.endpoint ?? config.otel.endpoint)
    .trim()
    .replace(/\/$/, "");
  if (!endpoint) {
    console.log(
      "[otel] export disabled (OTEL_EXPORTER_OTLP_ENDPOINT unset) — spans/metrics are no-ops",
    );
    return false;
  }

  const headers = parseOtelHeaders(config.otel.headers);
  const traceExporter = new OTLPTraceExporter({
    url: `${endpoint}/v1/traces`,
    headers,
    timeoutMillis: EXPORT_TIMEOUT_MS,
  });
  const metricExporter = new OTLPMetricExporter({
    url: `${endpoint}/v1/metrics`,
    headers,
    timeoutMillis: EXPORT_TIMEOUT_MS,
  });
  installExportErrorLogger();

  sdk = new NodeSDK({
    resource: new Resource({
      [ATTR_SERVICE_NAME]: config.otel.serviceName,
      [ATTR_SERVICE_VERSION]: "0.1.0",
      "deployment.environment": config.nodeEnv,
    }),
    traceExporter,
    metricReader: new PeriodicExportingMetricReader({
      exporter: metricExporter,
      exportIntervalMillis: 5_000,
      exportTimeoutMillis: EXPORT_TIMEOUT_MS,
    }),
  });

  try {
    sdk.start();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[otel] SDK failed to start — continuing without export: ${message}`);
    sdk = null;
    return false;
  }

  const meter = getMeter();
  policyScoreGauge = meter.createGauge("nights_watch.policy_score", {
    description: "Policy Score (0–100) per evaluation",
    unit: "1",
  });
  recoveryAttemptsCounter = meter.createCounter("nights_watch.recovery_attempts", {
    description: "Recovery attempts (rollback or re-plan)",
  });
  rollbackSuccessCounter = meter.createCounter("nights_watch.rollback_success", {
    description: "Successful rollback/re-plan outcomes",
  });
  rollbackFailCounter = meter.createCounter("nights_watch.rollback_failure", {
    description: "Failed rollback/re-plan outcomes",
  });
  recoveredExecutionsCounter = meter.createCounter(
    "nights_watch.recovered_executions",
    {
      description:
        "Runs that hit ≥1 policy violation but still completed the goal",
    },
  );
  recoveryDurationHistogram = meter.createHistogram(
    "nights_watch.recovery_duration_ms",
    {
      description: "Recovery duration from start to ready-to-resume (ms)",
      unit: "ms",
    },
  );
  // False-positive tracking seeded by fixtures in Phase 5+ demos
  falsePositiveNumerator = meter.createCounter(
    "nights_watch.false_positive_violations",
    { description: "Violations labeled false positive (fixture-seeded)" },
  );
  falsePositiveDenominator = meter.createCounter(
    "nights_watch.total_flagged_violations",
    { description: "Total policy violations flagged" },
  );
  console.log(
    `[otel] export enabled → ${endpoint} (service=${config.otel.serviceName})`,
  );
  return true;
}

/** Flush and shut down exporters (bounded wait; never throws). Call before process exit. */
export async function shutdownOtel(): Promise<void> {
  initialized = false;
  if (!sdk) return;
  const current = sdk;
  sdk = null;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      current.shutdown(),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          console.warn(
            `[otel] shutdown flush exceeded ${SHUTDOWN_TIMEOUT_MS}ms — dropping unsent telemetry`,
          );
          resolve();
        }, SHUTDOWN_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[otel] shutdown error ignored: ${message}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
  policyScoreGauge = null;
  recoveryAttemptsCounter = null;
  rollbackSuccessCounter = null;
  rollbackFailCounter = null;
  recoveredExecutionsCounter = null;
  recoveryDurationHistogram = null;
  falsePositiveNumerator = null;
  falsePositiveDenominator = null;
  console.log("[otel] shut down");
}

export function getTracer(name = "nights-watch"): Tracer {
  return trace.getTracer(name, "0.1.0");
}

export function getMeter(name = "nights-watch"): Meter {
  return metrics.getMeter(name, "0.1.0");
}

/** Record Policy Score gauge (Phase 3+). */
export function recordPolicyScore(
  score: number,
  attrs: Record<string, string> = {},
): void {
  ensureInstruments();
  policyScoreGauge?.record(score, attrs);
}

export function recordRecoveryAttempt(
  action: string,
  attrs: Record<string, string> = {},
): void {
  ensureInstruments();
  recoveryAttemptsCounter?.add(1, { ...attrs, action });
}

export function recordRollbackOutcome(
  success: boolean,
  attrs: Record<string, string> = {},
): void {
  ensureInstruments();
  if (success) rollbackSuccessCounter?.add(1, attrs);
  else rollbackFailCounter?.add(1, attrs);
}

export function recordRecoveredExecution(
  attrs: Record<string, string> = {},
): void {
  ensureInstruments();
  recoveredExecutionsCounter?.add(1, attrs);
}

export function recordRecoveryDurationMs(
  ms: number,
  attrs: Record<string, string> = {},
): void {
  ensureInstruments();
  recoveryDurationHistogram?.record(ms, attrs);
}

export function recordViolationFlagged(
  labeledFalsePositive: boolean,
  attrs: Record<string, string> = {},
): void {
  ensureInstruments();
  falsePositiveDenominator?.add(1, attrs);
  if (labeledFalsePositive) falsePositiveNumerator?.add(1, attrs);
}

function ensureInstruments(): void {
  if (policyScoreGauge && recoveryAttemptsCounter) return;
  try {
    const meter = getMeter();
    policyScoreGauge ??= meter.createGauge("nights_watch.policy_score", {
      description: "Policy Score (0–100) per evaluation",
      unit: "1",
    });
    recoveryAttemptsCounter ??= meter.createCounter(
      "nights_watch.recovery_attempts",
      { description: "Recovery attempts (rollback or re-plan)" },
    );
    rollbackSuccessCounter ??= meter.createCounter(
      "nights_watch.rollback_success",
      { description: "Successful rollback/re-plan outcomes" },
    );
    rollbackFailCounter ??= meter.createCounter(
      "nights_watch.rollback_failure",
      { description: "Failed rollback/re-plan outcomes" },
    );
    recoveredExecutionsCounter ??= meter.createCounter(
      "nights_watch.recovered_executions",
      {
        description:
          "Runs that hit ≥1 policy violation but still completed the goal",
      },
    );
    recoveryDurationHistogram ??= meter.createHistogram(
      "nights_watch.recovery_duration_ms",
      {
        description: "Recovery duration from start to ready-to-resume (ms)",
        unit: "ms",
      },
    );
    falsePositiveNumerator ??= meter.createCounter(
      "nights_watch.false_positive_violations",
      { description: "Violations labeled false positive (fixture-seeded)" },
    );
    falsePositiveDenominator ??= meter.createCounter(
      "nights_watch.total_flagged_violations",
      { description: "Total policy violations flagged" },
    );
  } catch {
    // metrics SDK not ready
  }
}

/** Canonical span names used across the project (Section 8 / OTel helpers). */
export const SpanNames = {
  TEST: "nights-watch.test",
  RUN_EXECUTE: "run.execute",
  PLAN_GENERATED: "plan.generated",
  EXECUTOR_STEP: "executor.step",
  CHECKPOINT_CREATED: "checkpoint.created",
  POLICY_EVALUATION: "policy.evaluation",
  POLICY_EXPLANATION: "policy.explanation",
  CHECKPOINT_RESTORED: "checkpoint.restored",
  RECOVERY_OUTCOME: "recovery.outcome",
} as const;

/** Start a long-lived parent span (e.g. a full run). Caller must end it. */
export function startParentSpan(
  name: string,
  attributes: Record<string, string | number | boolean> = {},
): Span {
  const span = getTracer().startSpan(name);
  for (const [key, value] of Object.entries(attributes)) {
    span.setAttribute(key, value);
  }
  return span;
}

/** Run work as a child of a stored parent SpanContext (e.g. async webhook). */
export async function withChildSpan<T>(
  parent: SpanContext,
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T> | T,
): Promise<T> {
  const ctx = trace.setSpanContext(ROOT_CONTEXT, parent);
  const tracer = getTracer();
  return context.with(ctx, () =>
    tracer.startActiveSpan(name, async (span) => {
      try {
        for (const [key, value] of Object.entries(attributes)) {
          span.setAttribute(key, value);
        }
        const result = await fn(span);
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        span.setStatus({ code: SpanStatusCode.ERROR, message });
        span.recordException(err instanceof Error ? err : new Error(message));
        throw err;
      } finally {
        span.end();
      }
    }),
  );
}

export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T> | T,
): Promise<T> {
  const tracer = getTracer();
  return tracer.startActiveSpan(name, async (span) => {
    try {
      for (const [key, value] of Object.entries(attributes)) {
        span.setAttribute(key, value);
      }
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      span.recordException(err instanceof Error ? err : new Error(message));
      throw err;
    } finally {
      span.end();
    }
  });
}
