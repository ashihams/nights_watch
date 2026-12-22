/** ContextProvider backed by the SigNoz MCP server (`signoz_search_traces`). */
import { gatherMcpContext } from "../../signoz/mcp-client.js";
import type {
  ContextProvider,
  ContextRequest,
  ExplanationContext,
} from "./types.js";

export const signozContextProvider: ContextProvider = {
  name: "signoz_mcp",

  async gather(request: ContextRequest): Promise<ExplanationContext> {
    const mcp = await gatherMcpContext({ runId: request.runId });
    return {
      source: "signoz_mcp",
      tool: mcp.toolName,
      invoked: mcp.invoked,
      ok: mcp.ok,
      text: mcp.text,
      note: mcp.ok
        ? "SigNoz MCP supplied related-trace context."
        : `SigNoz MCP was invoked but returned no usable context (${mcp.error ?? "empty"}).`,
      error: mcp.error,
    };
  },
};
