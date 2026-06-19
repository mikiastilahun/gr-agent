import { tool } from "ai";
import { z } from "zod";
import type { ToolSet } from "../tools.js";
import type { RunState } from "./state.js";

const TodoSchema = z.object({
  content: z.string(),
  status: z.enum(["pending", "in_progress", "completed"]),
});

/** The planning tool: maintain a per-run todo list the model can read back. */
export function planningTools(state: RunState): ToolSet {
  return {
    write_todos: tool({
      description:
        "Create or update the structured todo list for the current task. Pass the full list each time; it replaces the previous one.",
      inputSchema: z.object({ todos: z.array(TodoSchema) }),
      execute: async ({ todos }) => {
        state.todos = todos;
        return { todos: state.todos };
      },
    }),
  };
}
