import { describe, it, expect } from "vitest";
import { resolveModel, KNOWN_PROVIDERS, buildRegistry } from "../src/providers.js";

describe("providers", () => {
  it("lists the three supported providers", () => {
    expect([...KNOWN_PROVIDERS]).toEqual(["google", "anthropic", "openai"]);
  });

  it("resolves a known provider:model to a language model object", () => {
    const model = resolveModel("openai:gpt-4o");
    expect(model).toBeTruthy();
    // AI SDK language models expose a modelId string.
    expect((model as { modelId?: string }).modelId).toBe("gpt-4o");
  });

  it("throws a clear error for an unknown provider", () => {
    expect(() => resolveModel("cohere:command")).toThrow(/unknown provider "cohere"/i);
  });

  it("throws when the id has no provider prefix", () => {
    expect(() => resolveModel("gpt-4o")).toThrow(/expected "provider:model"/i);
  });

  it("buildRegistry returns a registry with a languageModel method", () => {
    const reg = buildRegistry();
    expect(typeof reg.languageModel).toBe("function");
  });
});
