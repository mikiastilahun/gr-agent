import { generateText, streamText, stepCountIs, Output, jsonSchema, type ModelMessage } from "ai";
import { resolveModel } from "./providers.js";
import { loadMcpTools } from "./mcp.js";
import { loadCustomTools, type ToolSet } from "./tools.js";
import { createRunState } from "./builtins/state.js";
import { planningTools } from "./builtins/planning.js";
import { virtualFilesystemTools } from "./builtins/filesystem.js";
import { sandboxTools } from "./builtins/sandbox.js";
import { subagentTool, type RunSubagent } from "./builtins/subagents.js";
import type { AgentConfig, Subagent } from "./config.js";

export type ModelMsg = { role: "user" | "assistant" | "system"; content: string };

export interface RunResult {
  text: string;
  output?: unknown;
  steps: unknown[];
}

export type NormalizedPart =
  | { type: "text"; text: string }
  | { type: "tool-call"; name: string; args: unknown }
  | { type: "tool-result"; name: string; result: unknown }
  | { type: "finish" }
  | { type: "error"; message: string };

export interface AgentEngine {
  invoke(messages: ModelMsg[], opts?: { responseSchema?: Record<string, unknown> }): Promise<RunResult>;
  stream(messages: ModelMsg[]): AsyncIterable<NormalizedPart>;
}

export interface BuiltAgent {
  agent: AgentEngine;
  toolNames: string[];
  closeMcp: () => Promise<void>;
}

export async function buildAgent(config: AgentConfig): Promise<BuiltAgent> {
  const model = resolveModel(config.model);
  const settings = config.modelSettings ?? {};
  const { tools: mcpTools, close: closeMcp } = await loadMcpTools(config.mcpServers);
  const customTools = await loadCustomTools(config.tools);
  const staticTools: ToolSet = { ...mcpTools, ...customTools };

  // Filesystem tools used by built-ins and shared with subagents within a run.
  const fileTools = (state: ReturnType<typeof createRunState>): ToolSet => {
    if (config.sandbox.enabled) return sandboxTools(config.sandbox);
    if (config.builtins.filesystem) return virtualFilesystemTools(state);
    return {};
  };

  // Assemble the toolset for one run. `includeTask` is false for subagents.
  const assemble = (state: ReturnType<typeof createRunState>, includeTask: boolean, scope?: string[]): ToolSet => {
    let base: ToolSet = { ...staticTools };
    if (scope) base = Object.fromEntries(Object.entries(base).filter(([n]) => scope.includes(n)));
    const planning = config.builtins.planning ? planningTools(state) : {};
    const files = fileTools(state);
    const task = includeTask && config.subagents.length > 0 ? subagentTool(config.subagents, runSubagent) : {};
    return { ...base, ...planning, ...files, ...task };
  };

  // Nested loop for a subagent: scoped tools, no `task`, own model + prompt.
  const runSubagent: RunSubagent = async (sa: Subagent, prompt: string) => {
    const state = createRunState();
    const tools = assemble(state, false, sa.tools);
    const result = await generateText({
      model: sa.model ? resolveModel(sa.model) : model,
      system: sa.systemPrompt ?? sa.prompt ?? "",
      messages: [{ role: "user", content: prompt }],
      tools,
      stopWhen: stepCountIs(config.maxSteps),
      ...settings,
    });
    return result.text;
  };

  const agent: AgentEngine = {
    async invoke(messages, opts) {
      const state = createRunState();
      const tools = assemble(state, true);
      const result = await generateText({
        model,
        system: config.systemPrompt,
        messages: messages as ModelMessage[],
        tools,
        stopWhen: stepCountIs(config.maxSteps),
        ...(opts?.responseSchema
          ? { output: Output.object({ schema: jsonSchema(opts.responseSchema) }) }
          : {}),
        ...settings,
      });
      return {
        text: result.text,
        output: opts?.responseSchema ? (result as { output?: unknown }).output : undefined,
        steps: result.steps as unknown[],
      };
    },

    async *stream(messages) {
      const state = createRunState();
      const tools = assemble(state, true);
      try {
        const result = streamText({
          model,
          system: config.systemPrompt,
          messages: messages as ModelMessage[],
          tools,
          stopWhen: stepCountIs(config.maxSteps),
          ...settings,
        });
        for await (const part of result.fullStream) {
          switch (part.type) {
            case "text-delta":
              if (part.text) yield { type: "text", text: part.text };
              break;
            case "tool-call":
              yield { type: "tool-call", name: part.toolName, args: part.input };
              break;
            case "tool-result":
              yield { type: "tool-result", name: part.toolName, result: part.output };
              break;
            case "error":
              yield { type: "error", message: String(part.error) };
              break;
          }
        }
        yield { type: "finish" };
      } catch (err) {
        yield { type: "error", message: (err as Error).message };
      }
    },
  };

  // toolNames for /health and /agent/info: static + the built-ins that a run adds.
  const probe = createRunState();
  const toolNames = Object.keys(assemble(probe, true));

  return { agent, toolNames, closeMcp };
}
