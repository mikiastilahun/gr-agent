import { createDeepAgent, LocalShellBackend } from "deepagents";
import { initChatModel } from "langchain";
import { toolStrategy } from "langchain";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { loadMcpTools } from "./mcp.js";
import { loadCustomTools } from "./tools.js";
import { buildContextMiddleware, passthroughContextSchema } from "./context.js";
import type { AgentConfig, Subagent } from "./config.js";
import type { MultiServerMCPClient } from "@langchain/mcp-adapters";

// A compiled deep agent, typed loosely to avoid coupling to deepagents internals.
export interface AgentLike {
  invoke: Function;
  stream: Function;
}

export interface BuiltAgent {
  // The default agent (free-text output).
  agent: AgentLike;
  // Agents compiled with a task-specific structured response format, keyed by
  // task name. Tasks without a responseSchema fall back to `agent`.
  taskAgents: Map<string, AgentLike>;
  client: MultiServerMCPClient | null;
  toolNames: string[];
}

/**
 * Assemble a deep agent from a config: resolve the model, gather tools from MCP
 * servers and custom modules, wire up subagents, and compile. Tasks that declare
 * a responseSchema get their own agent compiled with that structured output.
 */
export async function buildAgent(config: AgentConfig): Promise<BuiltAgent> {
  // 1. Tools: MCP servers + local custom modules. Dedupe by name (a module may
  //    export the same tool more than one way); MCP names are server-prefixed.
  const { tools: mcpTools, client } = await loadMcpTools(config.mcpServers);
  const customTools = await loadCustomTools(config.tools);
  const byName = new Map<string, StructuredToolInterface>();
  for (const t of [...mcpTools, ...customTools]) byName.set(t.name, t);
  const tools: StructuredToolInterface[] = [...byName.values()];

  // 2. Model: a bare "provider:model" string, or initChatModel when the
  //    deployment needs to tune parameters (temperature, maxTokens, ...).
  const model = config.modelOptions
    ? await initChatModel(config.model, config.modelOptions)
    : config.model;
  console.log(`[agent] model = ${config.model}`);

  // 3. Subagents: resolve their tool names to instances; default to all tools.
  const subagents = config.subagents.map((sa) => resolveSubagent(sa, byName));

  // 4. Sandbox: when enabled, give the agent shell + filesystem tools that act
  //    on the container it runs in (the container is the isolation boundary).
  let backend: LocalShellBackend | undefined;
  if (config.sandbox.enabled) {
    const rootDir = config.sandbox.rootDir ?? process.env.SANDBOX_ROOT ?? process.cwd();
    backend = new LocalShellBackend({
      rootDir,
      inheritEnv: config.sandbox.inheritEnv ?? true,
      ...(config.sandbox.timeout != null ? { timeout: config.sandbox.timeout } : {}),
      ...(config.sandbox.maxOutputBytes != null ? { maxOutputBytes: config.sandbox.maxOutputBytes } : {}),
      ...(config.sandbox.env ? { env: config.sandbox.env } : {}),
      ...(config.sandbox.virtualMode != null ? { virtualMode: config.sandbox.virtualMode } : {}),
    });
    console.log(`[agent] sandbox enabled (shell + filesystem), rootDir=${rootDir}`);
  }

  // Context engineering: a passthrough schema so tools can read runtime.context,
  // plus middleware that appends the rendered context block to the system prompt.
  const contextMiddleware = buildContextMiddleware(config);

  // Factory: shared model/tools/subagents/backend, optional structured responseFormat.
  const make = (responseFormat?: unknown): AgentLike =>
    createDeepAgent({
      model,
      tools,
      systemPrompt: config.systemPrompt,
      contextSchema: passthroughContextSchema,
      middleware: [contextMiddleware],
      ...(subagents.length > 0 ? { subagents } : {}),
      ...(backend ? { backend } : {}),
      ...(responseFormat ? { responseFormat } : {}),
    } as Parameters<typeof createDeepAgent>[0]) as AgentLike;

  const agent = make();

  // One agent per task that wants a structured verdict.
  const taskAgents = new Map<string, AgentLike>();
  for (const [name, task] of Object.entries(config.tasks)) {
    if (task.responseSchema) {
      taskAgents.set(name, make(toolStrategy(task.responseSchema as never)));
      console.log(`[agent] task "${name}" uses a structured response format`);
    }
  }

  return { agent, taskAgents, client, toolNames: [...byName.keys()] };
}

function resolveSubagent(sa: Subagent, byName: Map<string, StructuredToolInterface>) {
  const tools = sa.tools
    ?.map((name) => {
      const tool = byName.get(name);
      if (!tool) console.warn(`[agent] subagent "${sa.name}" references unknown tool "${name}"`);
      return tool;
    })
    .filter(Boolean);

  return {
    name: sa.name,
    description: sa.description,
    // deepagents' SubAgent type uses `systemPrompt`; accept `prompt` as an alias.
    systemPrompt: sa.systemPrompt ?? sa.prompt ?? "",
    ...(tools && tools.length > 0 ? { tools } : {}),
    ...(sa.model ? { model: sa.model } : {}),
  };
}
