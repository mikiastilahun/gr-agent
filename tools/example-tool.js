// Example custom tool module.
//
// A deployment can reference this file (or its own copy) from config.json's
// "tools" array. The loader accepts a default export, a `tools` array export,
// or any named exports that are LangChain tools.
//
// This module is plain JS so it can be mounted and loaded at runtime without a
// build step. Keep dependencies to what the image already provides
// (langchain / zod are installed).
import { tool } from "langchain";
import { z } from "zod";

export const addNumbers = tool(
  ({ a, b }) => `${a + b}`,
  {
    name: "add_numbers",
    description: "Add two numbers and return the sum.",
    schema: z.object({
      a: z.number().describe("first addend"),
      b: z.number().describe("second addend"),
    }),
  },
);

// Export tools as named exports (one of the three shapes the loader accepts).
// A `tools` array export or a default export would work equally well — but use
// exactly one shape per module to avoid loading the same tool twice.
