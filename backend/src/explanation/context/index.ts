/**
 * Context provider registry for the Explanation Layer.
 * Defaults to local data; tests swap it with `setContextProvider`.
 */
import { localContextProvider } from "./local-context-provider.js";
import type { ContextProvider } from "./types.js";

export type {
  ContextProvider,
  ContextRequest,
  ExplanationContext,
} from "./types.js";
export {
  createLocalContextProvider,
  localContextProvider,
  type LocalContextSources,
} from "./local-context-provider.js";

let provider: ContextProvider = localContextProvider;

export function getContextProvider(): ContextProvider {
  return provider;
}

export function setContextProvider(next: ContextProvider): void {
  provider = next;
}
