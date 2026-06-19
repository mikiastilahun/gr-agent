import { tool } from "ai";
import { z } from "zod";

export const add_numbers = tool({
  description: "Add two numbers and return their sum.",
  inputSchema: z.object({ a: z.number(), b: z.number() }),
  execute: async ({ a, b }) => ({ sum: a + b }),
});
