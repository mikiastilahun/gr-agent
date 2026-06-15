import { pathToFileURL } from "node:url";
import type { StructuredToolInterface } from "@langchain/core/tools";

/**
 * Dynamically load custom LangChain tools from local modules.
 *
 * Each module path may export tools in any of these shapes:
 *   - `export default tool` or `export default [tool, tool]`
 *   - `export const tools = [tool, tool]`
 *   - any number of named exports that are individual tools
 *
 * A "tool" is anything with a `name` and an `invoke` method (i.e. a LangChain
 * StructuredTool). This lets a deployment drop in bespoke tools alongside its
 * config without rebuilding the image.
 */
export async function loadCustomTools(
  modulePaths: string[],
): Promise<StructuredToolInterface[]> {
  const tools: StructuredToolInterface[] = [];

  for (const modPath of modulePaths) {
    const url = pathToFileURL(modPath).href;
    let mod: Record<string, unknown>;
    try {
      mod = await import(url);
    } catch (err) {
      throw new Error(`Failed to import tool module "${modPath}": ${(err as Error).message}`);
    }

    const candidates: unknown[] = [];
    if (mod.default !== undefined) candidates.push(mod.default);
    if (mod.tools !== undefined) candidates.push(mod.tools);
    for (const [key, val] of Object.entries(mod)) {
      if (key === "default" || key === "tools") continue;
      candidates.push(val);
    }

    const found = candidates.flat().filter(isTool);
    if (found.length === 0) {
      console.warn(`[tools] no tools found in module "${modPath}"`);
    } else {
      console.log(`[tools] loaded ${found.length} tool(s) from "${modPath}": ${found.map((t) => t.name).join(", ")}`);
    }
    tools.push(...found);
  }

  return tools;
}

function isTool(value: unknown): value is StructuredToolInterface {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { name?: unknown }).name === "string" &&
    typeof (value as { invoke?: unknown }).invoke === "function"
  );
}
