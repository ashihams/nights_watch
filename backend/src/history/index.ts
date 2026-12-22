/**
 * History provider registry for the Policy Engine.
 * Tests swap the provider with `setHistoryProvider`.
 */
import { signozHistoryProvider } from "./signoz-history-provider.js";
import type { HistoryProvider } from "./types.js";

export type { HistoryProvider, PriorPolicyContext } from "./types.js";

let provider: HistoryProvider = signozHistoryProvider;

export function getHistoryProvider(): HistoryProvider {
  return provider;
}

export function setHistoryProvider(next: HistoryProvider): void {
  provider = next;
}
