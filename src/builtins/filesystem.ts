import { tool } from "ai";
import { z } from "zod";
import type { ToolSet } from "../tools.js";
import type { RunState } from "./state.js";

/** In-memory filesystem tools scoped to one run's state.files map. */
export function virtualFilesystemTools(state: RunState): ToolSet {
  return {
    ls: tool({
      description: "List paths in the virtual filesystem, optionally filtered by a path prefix.",
      inputSchema: z.object({ path: z.string().optional() }),
      execute: async ({ path }) => {
        const all = [...state.files.keys()];
        return { paths: path ? all.filter((p) => p.startsWith(path)) : all };
      },
    }),
    read_file: tool({
      description: "Read the contents of a file from the virtual filesystem.",
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path }) => {
        if (!state.files.has(path)) throw new Error(`file not found: ${path}`);
        return { content: state.files.get(path)! };
      },
    }),
    write_file: tool({
      description: "Create or overwrite a file in the virtual filesystem.",
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      execute: async ({ path, content }) => {
        state.files.set(path, content);
        return { ok: true as const };
      },
    }),
    edit_file: tool({
      description: "Replace the first occurrence of oldString with newString in a file.",
      inputSchema: z.object({ path: z.string(), oldString: z.string(), newString: z.string() }),
      execute: async ({ path, oldString, newString }) => {
        const cur = state.files.get(path);
        if (cur === undefined) throw new Error(`file not found: ${path}`);
        if (!cur.includes(oldString)) throw new Error(`oldString not found in ${path}`);
        state.files.set(path, cur.replace(oldString, newString));
        return { ok: true as const };
      },
    }),
  };
}
