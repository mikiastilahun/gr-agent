import { describe, it, expect, vi } from "vitest";
import { subagentTool } from "../../src/builtins/subagents.js";
import type { Subagent } from "../../src/config.js";

const subs: Subagent[] = [
  { name: "researcher", description: "finds info" },
  { name: "writer", description: "writes prose" },
];

describe("task tool", () => {
  it("dispatches to the named subagent and returns its result", async () => {
    const run = vi.fn(async (_s, prompt: string) => `done: ${prompt}`);
    const tools = subagentTool(subs, run);
    const result = await tools.task.execute!({ subagent: "writer", prompt: "hi" }, {} as never);
    expect(result).toEqual({ result: "done: hi" });
    expect(run).toHaveBeenCalledWith(subs[1], "hi");
  });

  it("throws for an unknown subagent", async () => {
    const tools = subagentTool(subs, async () => "x");
    await expect(tools.task.execute!({ subagent: "ghost", prompt: "hi" }, {} as never)).rejects.toThrow(
      /unknown subagent "ghost"/i,
    );
  });
});
