/**
 * Inspect one run from the local SQLite store.
 * Usage: npm run runs:inspect -- run-XXXX
 */
import { config } from "../config/index.js";
import { closeCheckpointDb } from "../checkpoints/store.js";
import { buildRunReport } from "./run-report.js";

const runId = process.argv[2];
if (!runId) {
  console.error("Usage: npm run runs:inspect -- <runId>");
  process.exit(1);
}

try {
  console.log(`[runs:inspect] db=${config.checkpointDbPath}`);
  const report = buildRunReport(runId);
  console.log(report.lines.join("\n"));
  if (!report.found) process.exitCode = 1;
} finally {
  closeCheckpointDb();
}
