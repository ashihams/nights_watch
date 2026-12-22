/**
 * Context provider registry for the Explanation Layer.
 * Tests swap the provider with `setContextProvider`.
 */
import { signozContextProvider } from "./signoz-context-provider.js";
import type { ContextProvider } from "./types.js";

export type {
  ContextProvider,
  ContextRequest,
  ExplanationContext,
} from "./types.js";

let provider: ContextProvider = signozContextProvider;

export function getContextProvider(): ContextProvider {
  return provider;
}

export function setContextProvider(next: ContextProvider): void {
  provider = next;
}
