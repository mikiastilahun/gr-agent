import { describe, it, expect } from "vitest";
import { renderTemplate, executeRun, RunRegistry } from "../src/runner.js";
import type { AgentEngine } from "../src/agent.js";

describe("renderTemplate", () => {
  it("fills placeholders", () => {
    expect(renderTemplate("Hi {{name}}", { name: "Ada" })).toBe("Hi Ada");
  });
  it("throws listing missing variables", () => {
    expect(() => renderTemplate("{{a}} {{b}}", { a: 1 })).toThrow(/b/);
  });
});

describe("executeRun", () => {
  const engine: AgentEngine = {
    invoke: async (_m, opts) => ({
      text: "final answer",
      output: opts?.responseSchema ? { ok: true } : undefined,
      steps: [],
    }),
    stream: async function* () {},
  };

  it("records output text for a plain task", async () => {
    const reg = new RunRegistry();
    const rec = reg.create("t", { x: "1" });
    const done = await executeRun(engine, { prompt: "do {{x}}" }, rec);
    expect(done.status).toBe("completed");
    expect(done.output).toBe("final answer");
    expect(done.verdict).toBeUndefined();
  });

  it("records a verdict for a structured task", async () => {
    const reg = new RunRegistry();
    const rec = reg.create("t", {});
    const done = await executeRun(engine, { prompt: "go", responseSchema: { type: "object" } }, rec);
    expect(done.verdict).toEqual({ ok: true });
  });

  it("marks failed on a missing template variable", async () => {
    const reg = new RunRegistry();
    const rec = reg.create("t", {});
    const done = await executeRun(engine, { prompt: "need {{y}}" }, rec);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/y/);
  });
});
