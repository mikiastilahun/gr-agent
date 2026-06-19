import { describe, it, expect } from "vitest";
import { prefixToolNames, loadMcpTools } from "../src/mcp.js";

describe("prefixToolNames", () => {
  it("prefixes every tool key with '<server>__'", () => {
    const out = prefixToolNames("fs", { read: { description: "r" } as never, write: { description: "w" } as never });
    expect(Object.keys(out).sort()).toEqual(["fs__read", "fs__write"]);
  });
});

describe("loadMcpTools", () => {
  it("returns an empty toolset and a no-op close when no servers", async () => {
    const res = await loadMcpTools({});
    expect(res.tools).toEqual({});
    await expect(res.close()).resolves.toBeUndefined();
  });
});
