import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  initOtel,
  isOtelEnabled,
  recordPolicyScore,
  shutdownOtel,
  withSpan,
} from "../src/otel/index.js";

describe("optional OTel export", () => {
  it("is a no-op when no endpoint is configured", async () => {
    assert.equal(initOtel({ endpoint: "" }), false);
    assert.equal(isOtelEnabled(), false);

    const result = await withSpan("test.span", { k: "v" }, async (span) => {
      span.addEvent("e");
      recordPolicyScore(40, { runId: "run-x" });
      return 7;
    });
    assert.equal(result, 7);
    await shutdownOtel();
  });

  it("never throws or hangs when the collector is unreachable", async () => {
    // Port 9 (discard) on loopback: connection refused on dev machines and CI.
    assert.equal(initOtel({ endpoint: "http://127.0.0.1:9" }), true);
    assert.equal(isOtelEnabled(), true);

    await withSpan("test.span", {}, async () => {
      recordPolicyScore(70, { runId: "run-y" });
    });

    const started = Date.now();
    await shutdownOtel();
    assert.equal(isOtelEnabled(), false);
    assert.ok(Date.now() - started < 8_000, "shutdown must be bounded");
  });
});
