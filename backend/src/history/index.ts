/**
 * History provider registry for the Policy Engine.
 * Defaults to the local SQLite store; tests swap it with `setHistoryProvider`.
 */
import { sqliteHistoryProvider } from "./sqlite-history-provider.js";
import type { HistoryProvider } from "./types.js";

export type { HistoryProvider, PriorPolicyContext } from "./types.js";
export {
  createSqliteHistoryProvider,
  sqliteHistoryProvider,
  type SqliteHistoryProvider,
  type StoredEvaluation,
} from "./sqlite-history-provider.js";

let provider: HistoryProvider = sqliteHistoryProvider;

export function getHistoryProvider(): HistoryProvider {
  return provider;
}

export function setHistoryProvider(next: HistoryProvider): void {
  provider = next;
}
