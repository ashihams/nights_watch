/**
 * OTLP smoke test: emit one test span to whatever collector
 * OTEL_EXPORTER_OTLP_ENDPOINT points at (any OTLP HTTP backend).
 * Run: npm run otel:test
 */
import { config } from "../config/index.js";
import { initOtel, shutdownOtel, withSpan, SpanNames } from "./index.js";

async function main(): Promise<void> {
  if (!initOtel()) {
    console.log(
      "[otel:test] nothing to do — set OTEL_EXPORTER_OTLP_ENDPOINT (e.g. http://localhost:4318) to test export",
    );
    return;
  }

  const sentAt = new Date().toISOString();
  await withSpan(
    SpanNames.TEST,
    {
      "nights-watch.checkpoint": "otel-pipeline",
      "test.purpose": "Confirm OTLP export works",
      "test.sent_at": sentAt,
    },
    async (span) => {
      span.addEvent("test_span_emitted", {
        message: "Hello from Nights Watch",
      });
      console.log(`[otel:test] emitted span "${SpanNames.TEST}" at ${sentAt}`);
    },
  );

  await shutdownOtel();
  console.log(
    `[otel:test] done — look for service.name=${config.otel.serviceName} in your OTLP backend`,
  );
}

main().catch(async (err) => {
  console.error("[otel:test] failed:", err);
  await shutdownOtel().catch(() => undefined);
  process.exit(1);
});
