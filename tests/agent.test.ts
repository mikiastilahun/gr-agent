import { describe, it, expect, vi } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import { buildAgent } from "../src/agent.js";
import { ConfigSchema } from "../src/config.js";
import * as providers from "../src/providers.js";

function mockText(text: string) {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      finishReason: "stop",
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      content: [{ type: "text", text }],
      warnings: [],
    }),
  });
}

describe("buildAgent", () => {
  it("invokes the model and returns the final text", async () => {
    vi.spyOn(providers, "resolveModel").mockReturnValue(mockText("hello world") as never);
    const config = ConfigSchema.parse({ model: "openai:gpt-4o", builtins: { planning: false, filesystem: false } });
    const built = await buildAgent(config);
    const result = await built.agent.invoke([{ role: "user", content: "hi" }]);
    expect(result.text).toBe("hello world");
    await built.closeMcp();
  });

  it("exposes built-in tool names when enabled", async () => {
    vi.spyOn(providers, "resolveModel").mockReturnValue(mockText("x") as never);
    const config = ConfigSchema.parse({ model: "openai:gpt-4o" });
    const built = await buildAgent(config);
    // planning + virtual fs are on by default; names are visible via a dry run.
    expect(built.toolNames).toEqual(expect.arrayContaining(["write_todos", "read_file", "write_file"]));
    await built.closeMcp();
  });
});
