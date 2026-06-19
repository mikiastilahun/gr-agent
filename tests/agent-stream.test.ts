import { describe, it, expect, vi } from "vitest";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { buildAgent } from "../src/agent.js";
import { ConfigSchema } from "../src/config.js";
import * as providers from "../src/providers.js";

/**
 * Runtime stream test — drives buildAgent(...).agent.stream() through a
 * mocked streaming model and asserts the emitted NormalizedPart sequence.
 *
 * The doStream mock uses the low-level LanguageModelV3StreamPart format:
 *   - stream-start (required opening sentinel)
 *   - text-delta  { type, id, delta }   (field is `delta`, not `text`)
 *   - finish      { type, usage, finishReason }
 *
 * The Vercel AI SDK's streamText() adapts these into the high-level
 * TextStreamPart that fullStream emits, where text-delta becomes { type, id, text }.
 * agent.ts reads `part.text` from fullStream, so the mapping is transparent here.
 */
function mockStreaming(text: string) {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "stream-start", warnings: [] },
          { type: "text-delta", id: "t1", delta: text },
          {
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1 },
          },
        ],
      }),
    }),
  });
}

describe("agent.stream (runtime)", () => {
  it("emits text and finish NormalizedParts from a mocked streaming model", async () => {
    vi.spyOn(providers, "resolveModel").mockReturnValue(mockStreaming("hello stream") as never);

    const config = ConfigSchema.parse({
      model: "openai:gpt-4o",
      builtins: { planning: false, filesystem: false },
    });
    const built = await buildAgent(config);

    const parts: Array<unknown> = [];
    for await (const part of built.agent.stream([{ role: "user", content: "hi" }])) {
      parts.push(part);
    }

    await built.closeMcp();

    // Should contain at least one text part
    const textParts = parts.filter((p) => (p as { type: string }).type === "text");
    expect(textParts.length).toBeGreaterThan(0);
    expect(textParts[0]).toMatchObject({ type: "text", text: "hello stream" });

    // Last part should be finish
    const last = parts[parts.length - 1];
    expect(last).toEqual({ type: "finish" });
  });
});
