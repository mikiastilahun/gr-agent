export interface Todo {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

/** Mutable state for one agent run: planning todos and the virtual filesystem. */
export interface RunState {
  todos: Todo[];
  files: Map<string, string>;
}

export function createRunState(): RunState {
  return { todos: [], files: new Map() };
}
