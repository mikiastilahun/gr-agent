import { tool } from "ai";
import { z } from "zod";
import type { ToolSet } from "../tools.js";
import type { Subagent } from "../config.js";

export type RunSubagent = (subagent: Subagent, prompt: string) => Promise<string>;

/**
 * The `task` tool: delegate a sub-task to a named specialist subagent. The
 * actual nested agent loop is provided by agent.ts via `run`, which assembles
 * the subagent's scoped tools (without the `task` tool) and its own model.
 */
export function subagentTool(subagents: Subagent[], run: RunSubagent): ToolSet {
  const names = subagents.map((s) => s.name);
  const byName = new Map(subagents.map((s) => [s.name, s]));
  return {
    task: tool({
      description: `Delegate a focused sub-task to a specialist subagent. Available: ${names.join(", ") || "(none)"}.`,
      inputSchema: z.object({
        subagent: z.string().describe("Name of the subagent to delegate to"),
        prompt: z.string().describe("The task for the subagent"),
      }),
      execute: async ({ subagent, prompt }) => {
        const sa = byName.get(subagent);
        if (!sa) throw new Error(`Unknown subagent "${subagent}"; available: ${names.join(", ")}`);
        return { result: await run(sa, prompt) };
      },
    }),
  };
}
