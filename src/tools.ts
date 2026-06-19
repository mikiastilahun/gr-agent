import { pathToFileURL } from "node:url";
import type { Tool, ToolSet } from "ai";

export type { ToolSet };

function isTool(value: unknown): value is Tool {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { execute?: unknown }).execute === "function" &&
    ("inputSchema" in value || "description" in value)
  );
}

/**
 * Load AI SDK tools from local modules. Each module may export tools as:
 *   - named exports (keyed by the export name)
 *   - `export default tool` / `export default [tool, ...]`
 *   - `export const tools = [tool, ...]`
 * Array/default entries are keyed by an explicit `name` field if present, else `tool_<i>`.
 */
export async function loadCustomTools(modulePaths: string[]): Promise<ToolSet> {
  const set: ToolSet = {};

  for (const modPath of modulePaths) {
    let mod: Record<string, unknown>;
    try {
      mod = await import(pathToFileURL(modPath).href);
    } catch (err) {
      throw new Error(`Failed to import tool module "${modPath}": ${(err as Error).message}`);
    }

    let count = 0;
    const addAnon = (t: Tool) => {
      const named = (t as { name?: unknown }).name;
      const key = typeof named === "string" ? named : `tool_${count}`;
      set[key] = t;
      count++;
    };

    for (const candidate of [mod.default, mod.tools].flat()) {
      if (isTool(candidate)) addAnon(candidate);
    }
    for (const [key, val] of Object.entries(mod)) {
      if (key === "default" || key === "tools") continue;
      if (isTool(val)) {
        set[key] = val;
        count++;
      }
    }

    const added = Object.keys(set).length;
    if (count === 0) console.warn(`[tools] no tools found in module "${modPath}"`);
    else console.log(`[tools] loaded ${count} tool(s) from "${modPath}" (total ${added})`);
  }

  return set;
}
