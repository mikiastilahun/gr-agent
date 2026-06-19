import { describe, it, expect } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadCustomTools } from "../src/tools.js";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("loadCustomTools", () => {
  it("loads a named-export AI SDK tool keyed by its export name", async () => {
    const tools = await loadCustomTools([path.join(here, "fixtures/custom-tool.mjs")]);
    expect(Object.keys(tools)).toContain("add_numbers");
    const result = await tools.add_numbers.execute!({ a: 2, b: 3 }, {} as never);
    expect(result).toEqual({ sum: 5 });
  });

  it("returns an empty set for no module paths", async () => {
    expect(await loadCustomTools([])).toEqual({});
  });

  it("throws a clear error for an unimportable module", async () => {
    await expect(loadCustomTools(["/no/such/module.js"])).rejects.toThrow(/Failed to import tool module/);
  });
});
