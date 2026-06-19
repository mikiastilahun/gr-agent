import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ConfigSchema, loadConfig } from "../src/config.js";

describe("ConfigSchema", () => {
  it("applies defaults for an empty config", () => {
    const c = ConfigSchema.parse({});
    expect(c.model).toBe("google:gemini-2.5-flash");
    expect(c.systemPrompt).toBe("You are a helpful assistant.");
    expect(c.maxSteps).toBe(50);
    expect(c.builtins).toEqual({ planning: true, filesystem: true });
    expect(c.sandbox.enabled).toBe(false);
    expect(c.sandbox.inheritEnv).toBe(true);
  });

  it("normalizes sandbox: true to an enabled object", () => {
    const c = ConfigSchema.parse({ sandbox: true });
    expect(c.sandbox.enabled).toBe(true);
  });

  it("accepts a sandbox options object", () => {
    const c = ConfigSchema.parse({ sandbox: { enabled: true, rootDir: "/work", timeout: 5000 } });
    expect(c.sandbox.rootDir).toBe("/work");
    expect(c.sandbox.timeout).toBe(5000);
  });

  it("accepts stdio and http MCP servers", () => {
    const c = ConfigSchema.parse({
      mcpServers: {
        fs: { transport: "stdio", command: "npx", args: ["-y", "x"] },
        web: { transport: "http", url: "https://example.com/mcp" },
      },
    });
    expect(Object.keys(c.mcpServers)).toEqual(["fs", "web"]);
  });
});

describe("loadConfig", () => {
  let dir: string;
  const saved = { ...process.env };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "gr-cfg-"));
  });
  afterEach(async () => {
    process.env = { ...saved };
    await rm(dir, { recursive: true, force: true });
  });

  it("loads a config file and applies env overrides + resolves tool paths", async () => {
    const cfgPath = path.join(dir, "config.json");
    await writeFile(cfgPath, JSON.stringify({ model: "openai:gpt-4o", tools: ["./t.js"] }));
    process.env.CONFIG_PATH = cfgPath;
    process.env.MODEL = "anthropic:claude-sonnet-4-6";
    process.env.PORT = "9999";

    const c = await loadConfig();
    expect(c.model).toBe("anthropic:claude-sonnet-4-6"); // env wins
    expect(c.port).toBe(9999);
    expect(c.tools[0]).toBe(path.join(dir, "t.js")); // resolved against config dir
  });

  it("throws when CONFIG_PATH points to a missing file", async () => {
    process.env.CONFIG_PATH = path.join(dir, "nope.json");
    await expect(loadConfig()).rejects.toThrow(/no file found/i);
  });
});
