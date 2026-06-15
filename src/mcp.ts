import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import type { StructuredToolInterface } from "@langchain/core/tools";
import type { McpServer } from "./config.js";

export interface McpResult {
  tools: StructuredToolInterface[];
  client: MultiServerMCPClient | null;
}

/**
 * Build a MultiServerMCPClient from the configured servers and return their
 * combined tool set. The client is returned too so the caller can close it on
 * shutdown. Returns an empty result when no servers are configured.
 */
export async function loadMcpTools(
  servers: Record<string, McpServer>,
): Promise<McpResult> {
  const names = Object.keys(servers);
  if (names.length === 0) {
    return { tools: [], client: null };
  }

  console.log(`[mcp] connecting to ${names.length} server(s): ${names.join(", ")}`);
  const client = new MultiServerMCPClient({
    // Prefix tool names with the server name to avoid collisions across servers.
    prefixToolNameWithServerName: true,
    mcpServers: servers as Record<string, never>,
  });

  const tools = (await client.getTools()) as StructuredToolInterface[];
  console.log(`[mcp] loaded ${tools.length} tool(s): ${tools.map((t) => t.name).join(", ")}`);
  return { tools, client };
}
