import { describe, it, expect } from "vitest";
import { executeRun } from "../src/runner";
import type { RunRecord } from "../src/runner";

function makeRecord(input: Record<string, unknown>): RunRecord {
  return { runId: "r1", task: "t", status: "running", input, startedAt: "now" };
}

describe("executeRun context passing", () => {
  it("passes the merged context as the second invoke argument", async () => {
    let capturedOpts: unknown;
    const agent = {
      invoke: async (_input: unknown, opts?: unknown) => {
        capturedOpts = opts;
        return { messages: [{ content: "done" }] };
      },
      stream: async () => {},
    };
    const record = makeRecord({ text: "hi" });
    await executeRun(agent as never, { prompt: "Echo {{text}}" } as never, record, { environment: "prod" });
    expect(capturedOpts).toEqual({ context: { environment: "prod" } });
    expect(record.status).toBe("completed");
    expect(record.output).toBe("done");
  });

  it("omits the options argument when no context is given", async () => {
    let argCount = -1;
    const agent = {
      invoke: async (...args: unknown[]) => {
        argCount = args.length;
        return { messages: [{ content: "ok" }] };
      },
      stream: async () => {},
    };
    await executeRun(agent as never, { prompt: "no vars" } as never, makeRecord({}));
    expect(argCount).toBe(1);
  });
});
