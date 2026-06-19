import { describe, it, expect } from "vitest";
import { createRunState } from "../../src/builtins/state.js";
import { planningTools } from "../../src/builtins/planning.js";

describe("write_todos", () => {
  it("replaces the run's todo list and echoes it back", async () => {
    const state = createRunState();
    const tools = planningTools(state);
    const todos = [
      { content: "research", status: "in_progress" as const },
      { content: "write", status: "pending" as const },
    ];
    const result = await tools.write_todos.execute!({ todos }, {} as never);
    expect(result).toEqual({ todos });
    expect(state.todos).toEqual(todos);
  });
});
