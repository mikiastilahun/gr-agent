// Example custom tool: surface the current runtime context.
//
// Demonstrates the dynamic-context path end to end. Whatever a deployment sets
// in config.json's "context" (or a caller injects per request via a "context"
// field) is readable here through the tool runtime's `context`.
//
// Plain JS so it can be mounted and loaded at runtime without a build step.
import { tool } from "langchain";
import { z } from "zod";

export const whoami = tool(
  async (_input, runtime) => {
    const context = runtime?.context ?? {};
    return JSON.stringify(context);
  },
  {
    name: "whoami",
    description:
      "Return the current runtime context (e.g. organization, environment, userId) as JSON.",
    schema: z.object({}),
  },
);
