import type { NormalizedPart } from "./agent.js";

/** Map an engine stream part to the NDJSON event shape the browser UI consumes. */
export function partToEvent(part: NormalizedPart): Record<string, unknown> | null {
  switch (part.type) {
    case "text":
      return { type: "token", text: part.text };
    case "tool-call":
      return { type: "tool", name: part.name, args: part.args };
    case "tool-result":
      return { type: "tool_result", name: part.name, content: part.result };
    case "finish":
      return { type: "done" };
    case "error":
      return { type: "error", message: part.message };
    default:
      return null;
  }
}
