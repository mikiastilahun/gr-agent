import { createMCPClient } from "@ai-sdk/mcp";
import { Experimental_StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";
import type { McpServer } from "./config.js";
import type { ToolSet } from "./tools.js";

export interface McpResult {
  tools: ToolSet;
  close: () => Promise<void>;
}

/** Prefix every tool key with "<server>__" to avoid cross-server collisions. */
export function prefixToolNames(prefix: string, tools: ToolSet): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) out[`${prefix}__${name}`] = t;
  return out;
}

function makeTransport(server: McpServer) {
  if ("command" in server) {
    return new Experimental_StdioMCPTransport({
      command: server.command,
      args: server.args,
      env: server.env,
      cwd: server.cwd,
    });
  }
  // Remote: http (streamable) or sse.
  return { type: server.transport ?? "http", url: server.url, headers: server.headers } as const;
}

export async function loadMcpTools(servers: Record<string, McpServer>): Promise<McpResult> {
  const names = Object.keys(servers);
  if (names.length === 0) return { tools: {}, close: async () => {} };

  console.log(`[mcp] connecting to ${names.length} server(s): ${names.join(", ")}`);
  const clients: Array<{ close: () => Promise<void> }> = [];
  let tools: ToolSet = {};

  for (const name of names) {
    const client = await createMCPClient({ transport: makeTransport(servers[name]) as never });
    clients.push(client);
    const serverTools = (await client.tools()) as ToolSet;
    tools = { ...tools, ...prefixToolNames(name, serverTools) };
    console.log(`[mcp] ${name}: ${Object.keys(serverTools).length} tool(s)`);
  }

  console.log(`[mcp] loaded ${Object.keys(tools).length} tool(s): ${Object.keys(tools).join(", ")}`);
  return {
    tools,
    close: async () => {
      for (const c of clients) {
        try {
          await c.close();
        } catch (err) {
          console.error("[mcp] error closing client:", (err as Error).message);
        }
      }
    },
  };
}
