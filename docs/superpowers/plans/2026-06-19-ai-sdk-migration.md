# AI SDK Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rewrite gr-agent on the Vercel AI SDK (`ai` v6), preserving all current functionality, with zero LangChain/LangGraph/DeepAgents references.

**Architecture:** A config-driven agent engine built on `generateText`/`streamText` with multi-step tool calling (`stopWhen: stepCountIs`). Deep-agent built-ins (planning todos, virtual filesystem, shell sandbox, subagent delegation) are reimplemented as AI SDK tools, with planning/filesystem state created fresh per run. An Express server exposes the same HTTP API and a browser UI; MCP and custom tools are loaded into the toolset; structured-output tasks use `output: Output.object`.

**Tech Stack:** TypeScript (ESM, NodeNext), `ai`@^6, `@ai-sdk/google`, `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/mcp`, `zod`@^3, `express`@^4, `dotenv`, `tsx`, `vitest`.

## Global Constraints

- **No LangChain.** No imports of `langchain`, `langgraph`, `@langchain/*`, or `deepagents` anywhere in `src/`, `tools/`, tests, or docs. A grep for these strings must return nothing.
- **ESM + NodeNext.** `"type": "module"`; relative imports use `.js` extensions in TS source.
- **Provider ids are AI SDK native.** Model strings are `provider:model` where provider ∈ {`google`, `anthropic`, `openai`}, e.g. `google:gemini-2.5-flash`, `anthropic:claude-sonnet-4-6`, `openai:gpt-4o`.
- **Structured output uses `output:` (not `experimental_output`)** and is read from `result.output`. Generating it counts as a step.
- **Tools use `inputSchema`** (Zod) and an async `execute({...})`.
- **MCP imports:** `createMCPClient` from `@ai-sdk/mcp`; `Experimental_StdioMCPTransport` from `@ai-sdk/mcp/mcp-stdio`.
- **Tests:** `vitest run`. Built-in tool tests call `execute` directly; engine/server tests use `MockLanguageModelV2` from `ai/test`.
- **Node >= 20.**
- **Commit after every task** with a Conventional Commits message.

---

## File Structure

```
src/
  providers.ts        # provider registry + model resolution
  config.ts           # Zod config schema + loader (file + env)
  tools.ts            # load custom AI SDK tools from modules
  mcp.ts              # MCP clients, name-prefixing, aggregate close
  builtins/
    state.ts          # per-run state type + factory
    planning.ts       # write_todos tool
    filesystem.ts     # virtual ls/read_file/write_file/edit_file
    sandbox.ts        # execute_bash + real-fs file tools
    subagents.ts      # task tool (recursive nested loop)
  agent.ts            # buildAgent + engine { invoke, stream }
  runner.ts           # run registry, template rendering, executeRun
  stream-events.ts    # fullStream part -> NDJSON event mapping (pure)
  server.ts           # Express API + UI
  index.ts            # bootstrap + shutdown
tools/
  example-tool.js     # sample custom AI SDK tool
public/
  agent.html          # browser UI (kept; verify field names)
tests/                # vitest specs mirroring src/
```

---

### Task 1: Project setup — dependencies, tsconfig, test runner

**Files:**
- Modify: `package.json`
- Modify: `tsconfig.json`
- Create: `vitest.config.ts`
- Delete: none yet (old `src/*` rewritten in later tasks)

**Interfaces:**
- Produces: an installable project with `npm test`, `npm run typecheck`, `npm run dev` scripts and the AI SDK dependency set.

- [ ] **Step 1: Rewrite `package.json` dependencies and scripts**

```json
{
  "name": "gr-agent",
  "version": "0.2.0",
  "description": "Generic, deployment-configurable agent built on the Vercel AI SDK. Pass MCP servers, tools, and system prompts at runtime.",
  "type": "module",
  "main": "dist/index.js",
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "start": "tsx src/index.ts",
    "build": "tsc -p tsconfig.json",
    "serve": "node dist/index.js",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "test": "vitest run"
  },
  "dependencies": {
    "@ai-sdk/anthropic": "^3.0.0",
    "@ai-sdk/google": "^3.0.0",
    "@ai-sdk/mcp": "^1.0.0",
    "@ai-sdk/openai": "^3.0.0",
    "ai": "^6.0.0",
    "dotenv": "^16.4.0",
    "express": "^4.21.0",
    "zod": "^3.25.0"
  },
  "devDependencies": {
    "@types/express": "^4.17.21",
    "@types/node": "^22.0.0",
    "tsx": "^4.19.0",
    "typescript": "^5.6.0",
    "vitest": "^2.1.0"
  },
  "engines": { "node": ">=20" }
}
```

- [ ] **Step 2: Ensure `tsconfig.json` targets ESM/NodeNext**

Read the current `tsconfig.json`. Confirm/set these compiler options (keep existing `outDir`/`rootDir` if present):

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": "src"
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Create `vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
```

- [ ] **Step 4: Install dependencies**

Run: `npm install`
Expected: completes without errors; `node_modules/ai`, `node_modules/@ai-sdk/*`, `node_modules/vitest` exist. Verify removal of old deps: `ls node_modules/@langchain 2>/dev/null` prints nothing and `cat package.json | grep -E 'langchain|deepagents'` returns nothing.

- [ ] **Step 5: Sanity-check the test runner with a trivial test**

Create `tests/smoke.test.ts`:

```ts
import { describe, it, expect } from "vitest";

describe("smoke", () => {
  it("runs", () => {
    expect(1 + 1).toBe(2);
  });
});
```

Run: `npm test`
Expected: 1 passed.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts tests/smoke.test.ts
git commit -m "chore: swap LangChain deps for AI SDK and add vitest"
```

---

### Task 2: Provider registry (`src/providers.ts`)

**Files:**
- Create: `src/providers.ts`
- Test: `tests/providers.test.ts`

**Interfaces:**
- Produces:
  - `buildRegistry(): ProviderRegistry` — registry over google/anthropic/openai using env API keys.
  - `resolveModel(modelId: string): LanguageModel` — `registry.languageModel(modelId)`; throws a clear error for an unknown provider prefix.
  - `KNOWN_PROVIDERS: readonly ["google", "anthropic", "openai"]`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import { resolveModel, KNOWN_PROVIDERS } from "../src/providers.js";

describe("providers", () => {
  it("lists the three supported providers", () => {
    expect([...KNOWN_PROVIDERS]).toEqual(["google", "anthropic", "openai"]);
  });

  it("resolves a known provider:model to a language model object", () => {
    const model = resolveModel("openai:gpt-4o");
    expect(model).toBeTruthy();
    // AI SDK language models expose a modelId string.
    expect((model as { modelId?: string }).modelId).toBe("gpt-4o");
  });

  it("throws a clear error for an unknown provider", () => {
    expect(() => resolveModel("cohere:command")).toThrow(/unknown provider "cohere"/i);
  });

  it("throws when the id has no provider prefix", () => {
    expect(() => resolveModel("gpt-4o")).toThrow(/expected "provider:model"/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/providers.test.ts`
Expected: FAIL — cannot find module `../src/providers.js`.

- [ ] **Step 3: Implement `src/providers.ts`**

```ts
import { createProviderRegistry, type LanguageModel } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";

export const KNOWN_PROVIDERS = ["google", "anthropic", "openai"] as const;
export type KnownProvider = (typeof KNOWN_PROVIDERS)[number];

/** A registry over the three supported providers, keyed by their env API keys. */
export function buildRegistry() {
  return createProviderRegistry({
    google: createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_API_KEY }),
    anthropic: createAnthropic({ apiKey: process.env.ANTHROPIC_API_KEY }),
    openai: createOpenAI({ apiKey: process.env.OPENAI_API_KEY }),
  });
}

const registry = buildRegistry();

/**
 * Resolve a "provider:model" id to an AI SDK language model. The provider must
 * be one of KNOWN_PROVIDERS; settings (temperature, etc.) are applied at call
 * time, not here.
 */
export function resolveModel(modelId: string): LanguageModel {
  const sep = modelId.indexOf(":");
  if (sep <= 0) {
    throw new Error(`Invalid model id "${modelId}"; expected "provider:model" (e.g. "openai:gpt-4o")`);
  }
  const provider = modelId.slice(0, sep);
  if (!KNOWN_PROVIDERS.includes(provider as KnownProvider)) {
    throw new Error(`Unknown provider "${provider}"; supported: ${KNOWN_PROVIDERS.join(", ")}`);
  }
  return registry.languageModel(modelId as `${KnownProvider}:${string}`);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/providers.test.ts`
Expected: PASS (4 tests). If the registry resolves lazily and `modelId` is not exposed before a call, change the second test to assert `typeof model === "object"` and that resolution does not throw.

- [ ] **Step 5: Commit**

```bash
git add src/providers.ts tests/providers.test.ts
git commit -m "feat: provider registry for google/anthropic/openai"
```

---

### Task 3: Config schema + loader (`src/config.ts`)

**Files:**
- Create: `src/config.ts`
- Test: `tests/config.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - Types `AgentConfig`, `McpServer`, `Subagent`, `Task`, `Sandbox`.
  - `ConfigSchema` (zod).
  - `loadConfig(): Promise<AgentConfig>` — reads `CONFIG_PATH` (default `config.json`) then applies env overrides; resolves relative `tools` paths against the config dir.
- Config shape (the canonical schema for the whole project):
  - `model: string` (default `"google:gemini-2.5-flash"`)
  - `modelSettings?: Record<string, unknown>` (temperature, maxOutputTokens, topP, …)
  - `systemPrompt: string` (default `"You are a helpful assistant."`)
  - `maxSteps: number` (default `50`)
  - `builtins: { planning: boolean; filesystem: boolean }` (each default `true`)
  - `sandbox: { enabled: boolean; rootDir?: string; timeout?: number; maxOutputBytes?: number; inheritEnv: boolean; env?: Record<string,string> }` (accepts `true`/`false`/object; default disabled)
  - `mcpServers: Record<string, McpServer>` (default `{}`)
  - `tools: string[]` (default `[]`)
  - `subagents: Subagent[]` (default `[]`)
  - `tasks: Record<string, Task>` (default `{}`)
  - `host: string` (default `"0.0.0.0"`), `port: number` (default `8080`)
  - `McpServer`: stdio `{ transport?: "stdio"; command; args?; env?; cwd? }` or remote `{ transport?: "sse"|"http"; url; headers? }`
  - `Subagent`: `{ name; description; systemPrompt?; prompt?; tools?: string[]; model?: string }`
  - `Task`: `{ description?; prompt: string; responseSchema?: Record<string, unknown> }`

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/config.test.ts`
Expected: FAIL — cannot find module `../src/config.js`.

- [ ] **Step 3: Implement `src/config.ts`**

```ts
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const StdioServer = z.object({
  transport: z.literal("stdio").optional(),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  cwd: z.string().optional(),
});

const RemoteServer = z.object({
  transport: z.enum(["http", "sse"]).optional(),
  url: z.string().url(),
  headers: z.record(z.string()).optional(),
});

export const McpServerSchema = z.union([StdioServer, RemoteServer]);

export const TaskSchema = z.object({
  description: z.string().optional(),
  prompt: z.string(),
  // JSON Schema object; when present the task returns a structured `verdict`.
  responseSchema: z.record(z.any()).optional(),
});

export const SubagentSchema = z.object({
  name: z.string(),
  description: z.string(),
  prompt: z.string().optional(),
  systemPrompt: z.string().optional(),
  // Tool names (MCP or custom) this subagent may use; omit for all.
  tools: z.array(z.string()).optional(),
  model: z.string().optional(),
});

const SandboxOptions = z.object({
  enabled: z.boolean().default(true),
  rootDir: z.string().optional(),
  timeout: z.number().optional(),
  maxOutputBytes: z.number().optional(),
  inheritEnv: z.boolean().default(true),
  env: z.record(z.string()).optional(),
});

export const SandboxSchema = z
  .union([z.boolean(), SandboxOptions])
  .default(false)
  .transform((v) => (typeof v === "boolean" ? { enabled: v, inheritEnv: true } : { ...v }));

export const BuiltinsSchema = z
  .object({
    planning: z.boolean().default(true),
    filesystem: z.boolean().default(true),
  })
  .default({ planning: true, filesystem: true });

export const ConfigSchema = z.object({
  model: z.string().default("google:gemini-2.5-flash"),
  modelSettings: z.record(z.any()).optional(),
  systemPrompt: z.string().default("You are a helpful assistant."),
  maxSteps: z.coerce.number().default(50),
  builtins: BuiltinsSchema,
  sandbox: SandboxSchema,
  mcpServers: z.record(McpServerSchema).default({}),
  tools: z.array(z.string()).default([]),
  subagents: z.array(SubagentSchema).default([]),
  tasks: z.record(TaskSchema).default({}),
  host: z.string().default("0.0.0.0"),
  port: z.coerce.number().default(8080),
});

export type AgentConfig = z.infer<typeof ConfigSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;
export type Subagent = z.infer<typeof SubagentSchema>;
export type Task = z.infer<typeof TaskSchema>;
export type Sandbox = z.infer<typeof SandboxSchema>;

async function maybeFromFile(value: string | undefined): Promise<string | undefined> {
  if (!value) return undefined;
  if (existsSync(value)) return (await readFile(value, "utf8")).trim();
  return value;
}

export async function loadConfig(): Promise<AgentConfig> {
  const configPath = process.env.CONFIG_PATH || "config.json";
  let fileConfig: unknown = {};
  let baseDir = process.cwd();

  if (existsSync(configPath)) {
    fileConfig = JSON.parse(await readFile(configPath, "utf8"));
    baseDir = path.dirname(path.resolve(configPath));
    console.log(`[config] loaded ${path.resolve(configPath)}`);
  } else if (process.env.CONFIG_PATH) {
    throw new Error(`CONFIG_PATH set to "${configPath}" but no file found there`);
  } else {
    console.log("[config] no config.json found; using env + defaults");
  }

  const parsed = ConfigSchema.parse(fileConfig);

  if (process.env.MODEL) parsed.model = process.env.MODEL;
  const sysPrompt = await maybeFromFile(process.env.SYSTEM_PROMPT);
  if (sysPrompt) parsed.systemPrompt = sysPrompt;
  if (process.env.HOST) parsed.host = process.env.HOST;
  if (process.env.PORT) parsed.port = Number(process.env.PORT);
  if (process.env.SANDBOX != null) {
    parsed.sandbox = { ...parsed.sandbox, enabled: /^(1|true|yes|on)$/i.test(process.env.SANDBOX) };
  }
  if (process.env.MCP_SERVERS) {
    const envServers = z.record(McpServerSchema).parse(JSON.parse(process.env.MCP_SERVERS));
    parsed.mcpServers = { ...parsed.mcpServers, ...envServers };
  }

  parsed.tools = parsed.tools.map((p) => (path.isAbsolute(p) ? p : path.resolve(baseDir, p)));
  return parsed;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/config.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/config.ts tests/config.test.ts
git commit -m "feat: redesigned AI SDK config schema and loader"
```

---

### Task 4: Custom tool loader (`src/tools.ts`)

**Files:**
- Create: `src/tools.ts`
- Test: `tests/tools.test.ts`
- Test fixture: `tests/fixtures/custom-tool.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `type ToolSet = Record<string, Tool>` (re-export the AI SDK `ToolSet` type).
  - `loadCustomTools(modulePaths: string[]): Promise<ToolSet>` — imports each module, collects AI SDK tools from `default`, a `tools` export, or named exports, keyed by an inferred name.
- A "tool" is an AI SDK tool: an object with `execute: function` and an `inputSchema`/`description`. Because AI SDK tools are keyed by the variable/export name (not a `.name` field), the loader keys named-export tools by their export name; `default`/`tools` array entries are keyed by an explicit `name` property if present, else `tool_<i>`.

- [ ] **Step 1: Create the fixture module**

`tests/fixtures/custom-tool.mjs`:

```js
import { tool } from "ai";
import { z } from "zod";

export const add_numbers = tool({
  description: "Add two numbers",
  inputSchema: z.object({ a: z.number(), b: z.number() }),
  execute: async ({ a, b }) => ({ sum: a + b }),
});
```

- [ ] **Step 2: Write the failing test**

```ts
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
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/tools.test.ts`
Expected: FAIL — cannot find module `../src/tools.js`.

- [ ] **Step 4: Implement `src/tools.ts`**

```ts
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
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/tools.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
git add src/tools.ts tests/tools.test.ts tests/fixtures/custom-tool.mjs
git commit -m "feat: load custom AI SDK tools from modules"
```

---

### Task 5: MCP client + tool prefixing (`src/mcp.ts`)

**Files:**
- Create: `src/mcp.ts`
- Test: `tests/mcp.test.ts`

**Interfaces:**
- Consumes: `McpServer` from `config.ts`, `ToolSet` from `tools.ts`.
- Produces:
  - `interface McpResult { tools: ToolSet; close: () => Promise<void> }`
  - `loadMcpTools(servers: Record<string, McpServer>): Promise<McpResult>` — one client per server; tool names are prefixed `"<server>__<tool>"`; `close()` closes every client. Empty input → `{ tools: {}, close: async () => {} }`.
  - `prefixToolNames(prefix: string, tools: ToolSet): ToolSet` — exported pure helper (unit-testable without a live server).

- [ ] **Step 1: Write the failing test (pure prefixing only — no live MCP server)**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/mcp.test.ts`
Expected: FAIL — cannot find module `../src/mcp.js`.

- [ ] **Step 3: Implement `src/mcp.ts`**

```ts
import { createMCPClient } from "@ai-sdk/mcp";
import { Experimental_StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";
import type { McpServer } from "./config.js";
import type { ToolSet } from "./tools.js";

export interface McpResult {
  tools: ToolSet;
  close: () => Promise<void>;
}

/** Prefix every tool key with "<server>__" to avoid cross-server collisions. */
export function prefixToolNames(prefix: string, tools: ToolSet): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) out[`${prefix}__${name}`] = t;
  return out;
}

function makeTransport(server: McpServer) {
  if ("command" in server) {
    return new Experimental_StdioMCPTransport({
      command: server.command,
      args: server.args,
      env: server.env,
      cwd: server.cwd,
    });
  }
  // Remote: http (streamable) or sse.
  return { type: server.transport ?? "http", url: server.url, headers: server.headers } as const;
}

export async function loadMcpTools(servers: Record<string, McpServer>): Promise<McpResult> {
  const names = Object.keys(servers);
  if (names.length === 0) return { tools: {}, close: async () => {} };

  console.log(`[mcp] connecting to ${names.length} server(s): ${names.join(", ")}`);
  const clients: Array<{ close: () => Promise<void> }> = [];
  let tools: ToolSet = {};

  for (const name of names) {
    const client = await createMCPClient({ transport: makeTransport(servers[name]) as never });
    clients.push(client);
    const serverTools = (await client.tools()) as ToolSet;
    tools = { ...tools, ...prefixToolNames(name, serverTools) };
    console.log(`[mcp] ${name}: ${Object.keys(serverTools).length} tool(s)`);
  }

  console.log(`[mcp] loaded ${Object.keys(tools).length} tool(s): ${Object.keys(tools).join(", ")}`);
  return {
    tools,
    close: async () => {
      for (const c of clients) {
        try {
          await c.close();
        } catch (err) {
          console.error("[mcp] error closing client:", (err as Error).message);
        }
      }
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/mcp.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Typecheck (the MCP API surface is version-sensitive)**

Run: `npm run typecheck`
Expected: no errors. If `createMCPClient`/`Experimental_StdioMCPTransport`/the remote transport object shape differ in the installed `@ai-sdk/mcp` version, fix the imports/transport construction to match the type definitions in `node_modules/@ai-sdk/mcp`, keeping the exported `loadMcpTools`/`prefixToolNames`/`McpResult` signatures identical.

- [ ] **Step 6: Commit**

```bash
git add src/mcp.ts tests/mcp.test.ts
git commit -m "feat: AI SDK MCP client loading with per-server tool prefixing"
```

---

### Task 6: Per-run state + planning tool (`src/builtins/state.ts`, `src/builtins/planning.ts`)

**Files:**
- Create: `src/builtins/state.ts`
- Create: `src/builtins/planning.ts`
- Test: `tests/builtins/planning.test.ts`

**Interfaces:**
- Produces:
  - `interface Todo { content: string; status: "pending" | "in_progress" | "completed" }`
  - `interface RunState { todos: Todo[]; files: Map<string, string> }`
  - `createRunState(): RunState`
  - `planningTools(state: RunState): ToolSet` — `{ write_todos }`. `write_todos({ todos })` replaces `state.todos` and returns `{ todos }`.

- [ ] **Step 1: Create `src/builtins/state.ts`**

```ts
export interface Todo {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

/** Mutable state for one agent run: planning todos and the virtual filesystem. */
export interface RunState {
  todos: Todo[];
  files: Map<string, string>;
}

export function createRunState(): RunState {
  return { todos: [], files: new Map() };
}
```

- [ ] **Step 2: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import { createRunState } from "../../src/builtins/state.js";
import { planningTools } from "../../src/builtins/planning.js";

describe("write_todos", () => {
  it("replaces the run's todo list and echoes it back", async () => {
    const state = createRunState();
    const tools = planningTools(state);
    const todos = [
      { content: "research", status: "in_progress" as const },
      { content: "write", status: "pending" as const },
    ];
    const result = await tools.write_todos.execute!({ todos }, {} as never);
    expect(result).toEqual({ todos });
    expect(state.todos).toEqual(todos);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/builtins/planning.test.ts`
Expected: FAIL — cannot find module `../../src/builtins/planning.js`.

- [ ] **Step 4: Implement `src/builtins/planning.ts`**

```ts
import { tool } from "ai";
import { z } from "zod";
import type { ToolSet } from "../tools.js";
import type { RunState } from "./state.js";

const TodoSchema = z.object({
  content: z.string(),
  status: z.enum(["pending", "in_progress", "completed"]),
});

/** The planning tool: maintain a per-run todo list the model can read back. */
export function planningTools(state: RunState): ToolSet {
  return {
    write_todos: tool({
      description:
        "Create or update the structured todo list for the current task. Pass the full list each time; it replaces the previous one.",
      inputSchema: z.object({ todos: z.array(TodoSchema) }),
      execute: async ({ todos }) => {
        state.todos = todos;
        return { todos: state.todos };
      },
    }),
  };
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/builtins/planning.test.ts`
Expected: PASS (1 test).

- [ ] **Step 6: Commit**

```bash
git add src/builtins/state.ts src/builtins/planning.ts tests/builtins/planning.test.ts
git commit -m "feat: per-run state and write_todos planning tool"
```

---

### Task 7: Virtual filesystem tools (`src/builtins/filesystem.ts`)

**Files:**
- Create: `src/builtins/filesystem.ts`
- Test: `tests/builtins/filesystem.test.ts`

**Interfaces:**
- Consumes: `RunState` from `state.ts`.
- Produces: `virtualFilesystemTools(state: RunState): ToolSet` — `{ ls, read_file, write_file, edit_file }` over `state.files` (a `Map<string,string>`).
  - `ls({ path? })` → `{ paths: string[] }` (all keys, optionally filtered by prefix).
  - `read_file({ path })` → `{ content }` or throws "file not found".
  - `write_file({ path, content })` → `{ ok: true }` (creates/overwrites).
  - `edit_file({ path, oldString, newString })` → `{ ok: true }`; throws if `oldString` not found.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import { createRunState } from "../../src/builtins/state.js";
import { virtualFilesystemTools } from "../../src/builtins/filesystem.js";

describe("virtual filesystem", () => {
  it("writes, reads, lists, and edits files in run state", async () => {
    const state = createRunState();
    const fs = virtualFilesystemTools(state);

    await fs.write_file.execute!({ path: "/a.txt", content: "hello" }, {} as never);
    expect(state.files.get("/a.txt")).toBe("hello");

    const read = await fs.read_file.execute!({ path: "/a.txt" }, {} as never);
    expect(read).toEqual({ content: "hello" });

    const listed = await fs.ls.execute!({}, {} as never);
    expect(listed).toEqual({ paths: ["/a.txt"] });

    await fs.edit_file.execute!({ path: "/a.txt", oldString: "hello", newString: "world" }, {} as never);
    expect(state.files.get("/a.txt")).toBe("world");
  });

  it("read_file throws for a missing file", async () => {
    const fs = virtualFilesystemTools(createRunState());
    await expect(fs.read_file.execute!({ path: "/nope" }, {} as never)).rejects.toThrow(/not found/i);
  });

  it("edit_file throws when oldString is absent", async () => {
    const state = createRunState();
    state.files.set("/a.txt", "abc");
    const fs = virtualFilesystemTools(state);
    await expect(
      fs.edit_file.execute!({ path: "/a.txt", oldString: "zzz", newString: "y" }, {} as never),
    ).rejects.toThrow(/not found/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/builtins/filesystem.test.ts`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Implement `src/builtins/filesystem.ts`**

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/builtins/filesystem.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/builtins/filesystem.ts tests/builtins/filesystem.test.ts
git commit -m "feat: virtual in-memory filesystem tools"
```

---

### Task 8: Shell sandbox tools (`src/builtins/sandbox.ts`)

**Files:**
- Create: `src/builtins/sandbox.ts`
- Test: `tests/builtins/sandbox.test.ts`

**Interfaces:**
- Consumes: `Sandbox` from `config.ts`.
- Produces: `sandboxTools(sandbox: Sandbox): ToolSet` — `{ execute_bash, ls, read_file, write_file, edit_file }` operating on the real filesystem rooted at `sandbox.rootDir ?? process.env.SANDBOX_ROOT ?? process.cwd()`.
  - `execute_bash({ command })` → `{ stdout, stderr, exitCode }`; honors `timeout` and `maxOutputBytes` (truncates), uses `env` (merged over `process.env` when `inheritEnv`), runs with `cwd = rootDir`. Never throws on non-zero exit — returns the exit code so the model can react.
  - Real-fs `ls/read_file/write_file/edit_file` resolve paths against `rootDir` and refuse to escape it.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sandboxTools } from "../../src/builtins/sandbox.js";

describe("sandbox tools", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "gr-sbx-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("runs a shell command and returns stdout + exit code", async () => {
    const tools = sandboxTools({ enabled: true, rootDir: dir, inheritEnv: true });
    const result = (await tools.execute_bash.execute!({ command: "echo hi" }, {} as never)) as {
      stdout: string;
      exitCode: number;
    };
    expect(result.stdout.trim()).toBe("hi");
    expect(result.exitCode).toBe(0);
  });

  it("returns a non-zero exit code without throwing", async () => {
    const tools = sandboxTools({ enabled: true, rootDir: dir, inheritEnv: true });
    const result = (await tools.execute_bash.execute!({ command: "exit 3" }, {} as never)) as {
      exitCode: number;
    };
    expect(result.exitCode).toBe(3);
  });

  it("writes and reads a real file under rootDir", async () => {
    const tools = sandboxTools({ enabled: true, rootDir: dir, inheritEnv: true });
    await tools.write_file.execute!({ path: "note.txt", content: "data" }, {} as never);
    const read = (await tools.read_file.execute!({ path: "note.txt" }, {} as never)) as { content: string };
    expect(read.content).toBe("data");
  });

  it("refuses to escape rootDir", async () => {
    const tools = sandboxTools({ enabled: true, rootDir: dir, inheritEnv: true });
    await expect(
      tools.read_file.execute!({ path: "../../etc/passwd" }, {} as never),
    ).rejects.toThrow(/outside the sandbox/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/builtins/sandbox.test.ts`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Implement `src/builtins/sandbox.ts`**

```ts
import { exec } from "node:child_process";
import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import path from "node:path";
import { tool } from "ai";
import { z } from "zod";
import type { ToolSet } from "../tools.js";
import type { Sandbox } from "../config.js";

function rootOf(sandbox: Sandbox): string {
  return sandbox.rootDir ?? process.env.SANDBOX_ROOT ?? process.cwd();
}

/** Resolve a user-supplied path against root and reject escapes. */
function resolveInRoot(root: string, p: string): string {
  const abs = path.resolve(root, p);
  const rel = path.relative(root, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`path "${p}" is outside the sandbox root`);
  }
  return abs;
}

export function sandboxTools(sandbox: Sandbox): ToolSet {
  const root = rootOf(sandbox);
  const env = sandbox.inheritEnv ? { ...process.env, ...(sandbox.env ?? {}) } : { ...(sandbox.env ?? {}) };
  const timeout = sandbox.timeout ?? 120_000;
  const maxBuffer = sandbox.maxOutputBytes ?? 10 * 1024 * 1024;

  return {
    execute_bash: tool({
      description: "Run a shell command inside the sandbox container and capture stdout/stderr/exit code.",
      inputSchema: z.object({ command: z.string() }),
      execute: ({ command }) =>
        new Promise((resolve) => {
          exec(command, { cwd: root, env, timeout, maxBuffer }, (err, stdout, stderr) => {
            const code = err && typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : err ? 1 : 0;
            resolve({ stdout: String(stdout), stderr: String(stderr), exitCode: code });
          });
        }),
    }),
    ls: tool({
      description: "List entries of a directory inside the sandbox.",
      inputSchema: z.object({ path: z.string().optional() }),
      execute: async ({ path: p }) => ({ entries: await readdir(resolveInRoot(root, p ?? ".")) }),
    }),
    read_file: tool({
      description: "Read a file from the sandbox filesystem.",
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path: p }) => ({ content: await readFile(resolveInRoot(root, p), "utf8") }),
    }),
    write_file: tool({
      description: "Write a file to the sandbox filesystem (creates parent dirs).",
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      execute: async ({ path: p, content }) => {
        const abs = resolveInRoot(root, p);
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, content, "utf8");
        return { ok: true as const };
      },
    }),
    edit_file: tool({
      description: "Replace the first occurrence of oldString with newString in a sandbox file.",
      inputSchema: z.object({ path: z.string(), oldString: z.string(), newString: z.string() }),
      execute: async ({ path: p, oldString, newString }) => {
        const abs = resolveInRoot(root, p);
        const cur = await readFile(abs, "utf8");
        if (!cur.includes(oldString)) throw new Error(`oldString not found in ${p}`);
        await writeFile(abs, cur.replace(oldString, newString), "utf8");
        return { ok: true as const };
      },
    }),
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/builtins/sandbox.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/builtins/sandbox.ts tests/builtins/sandbox.test.ts
git commit -m "feat: shell sandbox tools (execute_bash + real-fs)"
```

---

### Task 9: Subagent `task` tool (`src/builtins/subagents.ts`)

**Files:**
- Create: `src/builtins/subagents.ts`
- Test: `tests/builtins/subagents.test.ts`

**Interfaces:**
- Consumes: `Subagent` from `config.ts`, `ToolSet`.
- Produces:
  - `type RunSubagent = (subagent: Subagent, prompt: string) => Promise<string>` — callback supplied by `agent.ts` that runs a nested agent loop and returns final text.
  - `subagentTool(subagents: Subagent[], run: RunSubagent): ToolSet` — `{ task }`. `task({ subagent, prompt })` looks up the named subagent and calls `run`; returns `{ result }`. Throws if the name is unknown.
  - Designed so subagents never receive the `task` tool themselves (recursion guard lives in `agent.ts`, which omits `task` when assembling subagent tools).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect, vi } from "vitest";
import { subagentTool } from "../../src/builtins/subagents.js";
import type { Subagent } from "../../src/config.js";

const subs: Subagent[] = [
  { name: "researcher", description: "finds info" },
  { name: "writer", description: "writes prose" },
];

describe("task tool", () => {
  it("dispatches to the named subagent and returns its result", async () => {
    const run = vi.fn(async (_s, prompt: string) => `done: ${prompt}`);
    const tools = subagentTool(subs, run);
    const result = await tools.task.execute!({ subagent: "writer", prompt: "hi" }, {} as never);
    expect(result).toEqual({ result: "done: hi" });
    expect(run).toHaveBeenCalledWith(subs[1], "hi");
  });

  it("throws for an unknown subagent", async () => {
    const tools = subagentTool(subs, async () => "x");
    await expect(tools.task.execute!({ subagent: "ghost", prompt: "hi" }, {} as never)).rejects.toThrow(
      /unknown subagent "ghost"/i,
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/builtins/subagents.test.ts`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Implement `src/builtins/subagents.ts`**

```ts
import { tool } from "ai";
import { z } from "zod";
import type { ToolSet } from "../tools.js";
import type { Subagent } from "../config.js";

export type RunSubagent = (subagent: Subagent, prompt: string) => Promise<string>;

/**
 * The `task` tool: delegate a sub-task to a named specialist subagent. The
 * actual nested agent loop is provided by agent.ts via `run`, which assembles
 * the subagent's scoped tools (without the `task` tool) and its own model.
 */
export function subagentTool(subagents: Subagent[], run: RunSubagent): ToolSet {
  const names = subagents.map((s) => s.name);
  const byName = new Map(subagents.map((s) => [s.name, s]));
  return {
    task: tool({
      description: `Delegate a focused sub-task to a specialist subagent. Available: ${names.join(", ") || "(none)"}.`,
      inputSchema: z.object({
        subagent: z.string().describe("Name of the subagent to delegate to"),
        prompt: z.string().describe("The task for the subagent"),
      }),
      execute: async ({ subagent, prompt }) => {
        const sa = byName.get(subagent);
        if (!sa) throw new Error(`Unknown subagent "${subagent}"; available: ${names.join(", ")}`);
        return { result: await run(sa, prompt) };
      },
    }),
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/builtins/subagents.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/builtins/subagents.ts tests/builtins/subagents.test.ts
git commit -m "feat: subagent delegation via task tool"
```

---

### Task 10: Agent engine (`src/agent.ts`)

**Files:**
- Create: `src/agent.ts`
- Test: `tests/agent.test.ts`

**Interfaces:**
- Consumes: `AgentConfig`/`Subagent`/`Task` from `config.ts`; `resolveModel` from `providers.ts`; `loadMcpTools` from `mcp.ts`; `loadCustomTools` from `tools.ts`; `createRunState`, `planningTools`, `virtualFilesystemTools`, `sandboxTools`, `subagentTool`, `RunSubagent`; `ai` (`generateText`, `streamText`, `stepCountIs`, `Output`, `jsonSchema`).
- Produces:
  - `interface RunResult { text: string; output?: unknown; steps: unknown[] }`
  - `type NormalizedPart = { type: "text"; text: string } | { type: "tool-call"; name: string; args: unknown } | { type: "tool-result"; name: string; result: unknown } | { type: "finish" } | { type: "error"; message: string }`
  - `interface AgentEngine { invoke(messages: ModelMsg[], opts?: { responseSchema?: Record<string, unknown> }): Promise<RunResult>; stream(messages: ModelMsg[]): AsyncIterable<NormalizedPart> }`
  - `type ModelMsg = { role: "user" | "assistant" | "system"; content: string }`
  - `interface BuiltAgent { agent: AgentEngine; toolNames: string[]; closeMcp: () => Promise<void> }`
  - `buildAgent(config: AgentConfig): Promise<BuiltAgent>`
- Behavior:
  - Static tools = MCP tools ∪ custom tools. Per run, build a fresh `RunState`; assemble per-run tools = static ∪ (planning if `builtins.planning`) ∪ (sandbox tools if `sandbox.enabled`, else virtual fs if `builtins.filesystem`) ∪ (task tool if subagents present).
  - `invoke` calls `generateText({ model, system, messages, tools, stopWhen: stepCountIs(maxSteps), ...modelSettings, ...(responseSchema ? { output: Output.object({ schema: jsonSchema(responseSchema) }) } : {}) })`; returns `{ text, output, steps }`.
  - `stream` calls `streamText(...)` and yields normalized parts from `fullStream`.
  - Subagent `run`: assembles the subagent's scoped tools (static tools filtered by `subagent.tools` if set, plus the same per-run planning/fs/sandbox tools, **without** the `task` tool), resolves its model (`subagent.model` or main model), runs `generateText`, returns `.text`.

- [ ] **Step 1: Write the failing test (uses a mock model so no network/keys needed)**

```ts
import { describe, it, expect } from "vitest";
import { MockLanguageModelV2 } from "ai/test";
import { buildAgent } from "../src/agent.js";
import { ConfigSchema } from "../src/config.js";
import * as providers from "../src/providers.js";

function mockText(text: string) {
  return new MockLanguageModelV2({
    doGenerate: async () => ({
      finishReason: "stop",
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      content: [{ type: "text", text }],
      warnings: [],
    }),
  });
}

describe("buildAgent", () => {
  it("invokes the model and returns the final text", async () => {
    vi.spyOn(providers, "resolveModel").mockReturnValue(mockText("hello world") as never);
    const config = ConfigSchema.parse({ model: "openai:gpt-4o", builtins: { planning: false, filesystem: false } });
    const built = await buildAgent(config);
    const result = await built.agent.invoke([{ role: "user", content: "hi" }]);
    expect(result.text).toBe("hello world");
    await built.closeMcp();
  });

  it("exposes built-in tool names when enabled", async () => {
    vi.spyOn(providers, "resolveModel").mockReturnValue(mockText("x") as never);
    const config = ConfigSchema.parse({ model: "openai:gpt-4o" });
    const built = await buildAgent(config);
    // planning + virtual fs are on by default; names are visible via a dry run.
    expect(built.toolNames).toEqual(expect.arrayContaining(["write_todos", "read_file", "write_file"]));
    await built.closeMcp();
  });
});
```

Add `import { vi } from "vitest";` at the top of the test file.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/agent.test.ts`
Expected: FAIL — cannot find module `../src/agent.js`.

- [ ] **Step 3: Implement `src/agent.ts`**

```ts
import { generateText, streamText, stepCountIs, Output, jsonSchema, type ModelMessage } from "ai";
import { resolveModel } from "./providers.js";
import { loadMcpTools } from "./mcp.js";
import { loadCustomTools, type ToolSet } from "./tools.js";
import { createRunState } from "./builtins/state.js";
import { planningTools } from "./builtins/planning.js";
import { virtualFilesystemTools } from "./builtins/filesystem.js";
import { sandboxTools } from "./builtins/sandbox.js";
import { subagentTool, type RunSubagent } from "./builtins/subagents.js";
import type { AgentConfig, Subagent } from "./config.js";

export type ModelMsg = { role: "user" | "assistant" | "system"; content: string };

export interface RunResult {
  text: string;
  output?: unknown;
  steps: unknown[];
}

export type NormalizedPart =
  | { type: "text"; text: string }
  | { type: "tool-call"; name: string; args: unknown }
  | { type: "tool-result"; name: string; result: unknown }
  | { type: "finish" }
  | { type: "error"; message: string };

export interface AgentEngine {
  invoke(messages: ModelMsg[], opts?: { responseSchema?: Record<string, unknown> }): Promise<RunResult>;
  stream(messages: ModelMsg[]): AsyncIterable<NormalizedPart>;
}

export interface BuiltAgent {
  agent: AgentEngine;
  toolNames: string[];
  closeMcp: () => Promise<void>;
}

export async function buildAgent(config: AgentConfig): Promise<BuiltAgent> {
  const model = resolveModel(config.model);
  const settings = config.modelSettings ?? {};
  const { tools: mcpTools, close: closeMcp } = await loadMcpTools(config.mcpServers);
  const customTools = await loadCustomTools(config.tools);
  const staticTools: ToolSet = { ...mcpTools, ...customTools };

  // Filesystem tools used by built-ins and shared with subagents within a run.
  const fileTools = (state: ReturnType<typeof createRunState>): ToolSet => {
    if (config.sandbox.enabled) return sandboxTools(config.sandbox);
    if (config.builtins.filesystem) return virtualFilesystemTools(state);
    return {};
  };

  // Assemble the toolset for one run. `includeTask` is false for subagents.
  const assemble = (state: ReturnType<typeof createRunState>, includeTask: boolean, scope?: string[]): ToolSet => {
    let base: ToolSet = { ...staticTools };
    if (scope) base = Object.fromEntries(Object.entries(base).filter(([n]) => scope.includes(n)));
    const planning = config.builtins.planning ? planningTools(state) : {};
    const files = fileTools(state);
    const task = includeTask && config.subagents.length > 0 ? subagentTool(config.subagents, runSubagent) : {};
    return { ...base, ...planning, ...files, ...task };
  };

  // Nested loop for a subagent: scoped tools, no `task`, own model + prompt.
  const runSubagent: RunSubagent = async (sa: Subagent, prompt: string) => {
    const state = createRunState();
    const tools = assemble(state, false, sa.tools);
    const result = await generateText({
      model: sa.model ? resolveModel(sa.model) : model,
      system: sa.systemPrompt ?? sa.prompt ?? "",
      messages: [{ role: "user", content: prompt }],
      tools,
      stopWhen: stepCountIs(config.maxSteps),
      ...settings,
    });
    return result.text;
  };

  const agent: AgentEngine = {
    async invoke(messages, opts) {
      const state = createRunState();
      const tools = assemble(state, true);
      const result = await generateText({
        model,
        system: config.systemPrompt,
        messages: messages as ModelMessage[],
        tools,
        stopWhen: stepCountIs(config.maxSteps),
        ...(opts?.responseSchema
          ? { output: Output.object({ schema: jsonSchema(opts.responseSchema) }) }
          : {}),
        ...settings,
      });
      return { text: result.text, output: (result as { output?: unknown }).output, steps: result.steps };
    },

    async *stream(messages) {
      const state = createRunState();
      const tools = assemble(state, true);
      try {
        const result = streamText({
          model,
          system: config.systemPrompt,
          messages: messages as ModelMessage[],
          tools,
          stopWhen: stepCountIs(config.maxSteps),
          ...settings,
        });
        for await (const part of result.fullStream) {
          switch (part.type) {
            case "text":
              if (part.text) yield { type: "text", text: part.text };
              break;
            case "tool-call":
              yield { type: "tool-call", name: part.toolName, args: part.input };
              break;
            case "tool-result":
              yield { type: "tool-result", name: part.toolName, result: part.output };
              break;
            case "error":
              yield { type: "error", message: String((part as { error?: unknown }).error) };
              break;
          }
        }
        yield { type: "finish" };
      } catch (err) {
        yield { type: "error", message: (err as Error).message };
      }
    },
  };

  // toolNames for /health and /agent/info: static + the built-ins that a run adds.
  const probe = createRunState();
  const toolNames = Object.keys(assemble(probe, true));

  return { agent, toolNames, closeMcp };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/agent.test.ts`
Expected: PASS (2 tests). If `ai/test`'s `MockLanguageModelV2` constructor/`doGenerate` shape differs in the installed version, adjust the mock to match `node_modules/ai/test` types (the engine code under test does not change). If the `fullStream` part field for text deltas is `textDelta` rather than `text` in the installed version, update the `case "text"` mapping accordingly (see Task 12 which depends on this mapping).

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: no errors. Reconcile any `ModelMessage`/`Output`/`jsonSchema` import differences against the installed `ai` types, keeping exported signatures stable.

- [ ] **Step 6: Commit**

```bash
git add src/agent.ts tests/agent.test.ts
git commit -m "feat: AI SDK agent engine with built-ins and subagents"
```

---

### Task 11: Run registry, templating, executeRun (`src/runner.ts`)

**Files:**
- Create: `src/runner.ts`
- Test: `tests/runner.test.ts`

**Interfaces:**
- Consumes: `AgentEngine`, `RunResult` from `agent.ts`; `Task` from `config.ts`.
- Produces:
  - `type RunStatus = "running" | "completed" | "failed"`
  - `interface RunRecord { runId; task; status; input; startedAt; finishedAt?; output?: string; verdict?: unknown; result?: unknown; error?: string }`
  - `class RunRegistry { create(task, input): RunRecord; get(id): RunRecord | undefined }`
  - `renderTemplate(template: string, vars: Record<string, unknown>): string` — fills `{{key}}`; throws listing missing vars.
  - `executeRun(engine: AgentEngine, task: Task, record: RunRecord): Promise<RunRecord>` — renders prompt, calls `engine.invoke(..., { responseSchema })`, sets `output`/`verdict`/`result`/`status`.
  - `postCallback(url: string, record: RunRecord): Promise<void>`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from "vitest";
import { renderTemplate, executeRun, RunRegistry } from "../src/runner.js";
import type { AgentEngine } from "../src/agent.js";

describe("renderTemplate", () => {
  it("fills placeholders", () => {
    expect(renderTemplate("Hi {{name}}", { name: "Ada" })).toBe("Hi Ada");
  });
  it("throws listing missing variables", () => {
    expect(() => renderTemplate("{{a}} {{b}}", { a: 1 })).toThrow(/b/);
  });
});

describe("executeRun", () => {
  const engine: AgentEngine = {
    invoke: async (_m, opts) => ({
      text: "final answer",
      output: opts?.responseSchema ? { ok: true } : undefined,
      steps: [],
    }),
    stream: async function* () {},
  };

  it("records output text for a plain task", async () => {
    const reg = new RunRegistry();
    const rec = reg.create("t", { x: "1" });
    const done = await executeRun(engine, { prompt: "do {{x}}" }, rec);
    expect(done.status).toBe("completed");
    expect(done.output).toBe("final answer");
    expect(done.verdict).toBeUndefined();
  });

  it("records a verdict for a structured task", async () => {
    const reg = new RunRegistry();
    const rec = reg.create("t", {});
    const done = await executeRun(engine, { prompt: "go", responseSchema: { type: "object" } }, rec);
    expect(done.verdict).toEqual({ ok: true });
  });

  it("marks failed on a missing template variable", async () => {
    const reg = new RunRegistry();
    const rec = reg.create("t", {});
    const done = await executeRun(engine, { prompt: "need {{y}}" }, rec);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/y/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/runner.test.ts`
Expected: FAIL — cannot find module `../src/runner.js`.

- [ ] **Step 3: Implement `src/runner.ts`**

```ts
import { randomUUID } from "node:crypto";
import type { AgentEngine } from "./agent.js";
import type { Task } from "./config.js";

export type RunStatus = "running" | "completed" | "failed";

export interface RunRecord {
  runId: string;
  task: string;
  status: RunStatus;
  input: Record<string, unknown>;
  startedAt: string;
  finishedAt?: string;
  output?: string;
  verdict?: unknown;
  result?: unknown;
  error?: string;
}

export class RunRegistry {
  private runs = new Map<string, RunRecord>();
  constructor(private readonly maxRuns = 1000) {}

  create(task: string, input: Record<string, unknown>): RunRecord {
    const record: RunRecord = {
      runId: randomUUID(),
      task,
      status: "running",
      input,
      startedAt: new Date().toISOString(),
    };
    this.runs.set(record.runId, record);
    this.trim();
    return record;
  }

  get(runId: string): RunRecord | undefined {
    return this.runs.get(runId);
  }

  private trim(): void {
    if (this.runs.size <= this.maxRuns) return;
    const finished = [...this.runs.values()]
      .filter((r) => r.status !== "running")
      .sort((a, b) => (a.finishedAt ?? "").localeCompare(b.finishedAt ?? ""));
    for (const r of finished) {
      if (this.runs.size <= this.maxRuns) break;
      this.runs.delete(r.runId);
    }
  }
}

export function renderTemplate(template: string, vars: Record<string, unknown>): string {
  const missing: string[] = [];
  const rendered = template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, key: string) => {
    if (!(key in vars) || vars[key] == null) {
      missing.push(key);
      return "";
    }
    return String(vars[key]);
  });
  if (missing.length > 0) {
    throw new Error(`Missing trigger variable(s): ${[...new Set(missing)].join(", ")}`);
  }
  return rendered;
}

export async function executeRun(engine: AgentEngine, task: Task, record: RunRecord): Promise<RunRecord> {
  try {
    const content = renderTemplate(task.prompt, record.input);
    const result = await engine.invoke([{ role: "user", content }], { responseSchema: task.responseSchema });
    record.output = result.text;
    record.verdict = task.responseSchema ? result.output : undefined;
    record.result = { text: result.text, steps: result.steps };
    record.status = "completed";
  } catch (err) {
    record.status = "failed";
    record.error = (err as Error).message;
  } finally {
    record.finishedAt = new Date().toISOString();
  }
  return record;
}

export async function postCallback(callbackUrl: string, record: RunRecord): Promise<void> {
  try {
    await fetch(callbackUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(record),
    });
  } catch (err) {
    console.error(`[callback] failed to POST ${callbackUrl}:`, (err as Error).message);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/runner.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/runner.ts tests/runner.test.ts
git commit -m "feat: run registry, templating, and executeRun"
```

---

### Task 12: Stream-event mapping + HTTP server (`src/stream-events.ts`, `src/server.ts`)

**Files:**
- Create: `src/stream-events.ts`
- Create: `src/server.ts`
- Test: `tests/stream-events.test.ts`

**Interfaces:**
- Consumes: `NormalizedPart` from `agent.ts`; `BuiltAgent`/`AgentEngine` from `agent.ts`; `AgentConfig` from `config.ts`; `RunRegistry`/`executeRun`/`postCallback` from `runner.ts`.
- Produces:
  - `partToEvent(part: NormalizedPart): Record<string, unknown> | null` (pure) — maps `text`→`{type:"token",text}`, `tool-call`→`{type:"tool",name,args}`, `tool-result`→`{type:"tool_result",name,content}`, `finish`→`{type:"done"}`, `error`→`{type:"error",message}`.
  - `startServer(built: BuiltAgent, config: AgentConfig): Promise<void>` — endpoints `/health`, `/agent`, `/agent/info`, `/agent/stream`, `/run/:task`, `/runs/:id`, `/invoke`, `/stream`.

- [ ] **Step 1: Write the failing test for the pure mapper**

```ts
import { describe, it, expect } from "vitest";
import { partToEvent } from "../src/stream-events.js";

describe("partToEvent", () => {
  it("maps text to a token event", () => {
    expect(partToEvent({ type: "text", text: "hi" })).toEqual({ type: "token", text: "hi" });
  });
  it("maps tool-call to a tool event", () => {
    expect(partToEvent({ type: "tool-call", name: "ls", args: { p: "/" } })).toEqual({
      type: "tool",
      name: "ls",
      args: { p: "/" },
    });
  });
  it("maps tool-result to a tool_result event", () => {
    expect(partToEvent({ type: "tool-result", name: "ls", result: { paths: [] } })).toEqual({
      type: "tool_result",
      name: "ls",
      content: { paths: [] },
    });
  });
  it("maps finish and error", () => {
    expect(partToEvent({ type: "finish" })).toEqual({ type: "done" });
    expect(partToEvent({ type: "error", message: "boom" })).toEqual({ type: "error", message: "boom" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/stream-events.test.ts`
Expected: FAIL — cannot find module `../src/stream-events.js`.

- [ ] **Step 3: Implement `src/stream-events.ts`**

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/stream-events.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Implement `src/server.ts`**

```ts
import path from "node:path";
import express from "express";
import type { BuiltAgent } from "./agent.js";
import type { AgentConfig } from "./config.js";
import { RunRegistry, executeRun, postCallback } from "./runner.js";
import { partToEvent } from "./stream-events.js";
import type { ModelMsg } from "./agent.js";

const PUBLIC_DIR = path.join(process.cwd(), "public");

export async function startServer(built: BuiltAgent, config: AgentConfig): Promise<void> {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const runs = new RunRegistry();

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      model: config.model,
      tools: built.toolNames,
      subagents: config.subagents.map((s) => s.name),
      tasks: Object.keys(config.tasks),
      sandbox: config.sandbox.enabled,
    });
  });

  app.get("/agent", (_req, res) => res.sendFile(path.join(PUBLIC_DIR, "agent.html")));
  app.get("/agent/info", (_req, res) => res.json(buildInfo(built, config)));

  app.post("/agent/stream", async (req, res) => {
    let messages: ModelMsg[];
    try {
      messages = toMessages(req.body);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }
    res.setHeader("Content-Type", "application/x-ndjson");
    try {
      for await (const part of built.agent.stream(messages)) {
        const evt = partToEvent(part);
        if (evt) res.write(JSON.stringify(evt) + "\n");
      }
      res.end();
    } catch (err) {
      res.write(JSON.stringify({ type: "error", message: (err as Error).message }) + "\n");
      res.end();
    }
  });

  app.post("/run/:task", async (req, res) => {
    const taskName = req.params.task;
    const task = config.tasks[taskName];
    if (!task) {
      res.status(404).json({ error: `Unknown task "${taskName}"`, tasks: Object.keys(config.tasks) });
      return;
    }
    const { async: isAsync, callbackUrl, ...vars } = (req.body ?? {}) as Record<string, unknown>;
    const record = runs.create(taskName, vars);

    if (isAsync || callbackUrl) {
      res.status(202).json({ runId: record.runId, status: record.status });
      void executeRun(built.agent, task, record).then((done) => {
        console.log(`[run] ${done.runId} (${taskName}) -> ${done.status}`);
        if (typeof callbackUrl === "string") void postCallback(callbackUrl, done);
      });
      return;
    }
    const done = await executeRun(built.agent, task, record);
    console.log(`[run] ${done.runId} (${taskName}) -> ${done.status}`);
    res.status(done.status === "failed" ? 500 : 200).json(done);
  });

  app.get("/runs/:id", (req, res) => {
    const record = runs.get(req.params.id);
    if (!record) {
      res.status(404).json({ error: `Unknown run "${req.params.id}"` });
      return;
    }
    res.json(record);
  });

  app.post("/invoke", async (req, res) => {
    try {
      const result = await built.agent.invoke(toMessages(req.body));
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post("/stream", async (req, res) => {
    try {
      const messages = toMessages(req.body);
      res.setHeader("Content-Type", "application/x-ndjson");
      for await (const part of built.agent.stream(messages)) {
        res.write(JSON.stringify(part) + "\n");
      }
      res.end();
    } catch (err) {
      if (!res.headersSent) res.status(500);
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  });

  await new Promise<void>((resolve) => {
    app.listen(config.port, config.host, () => {
      console.log(`[server] gr-agent listening on http://${config.host}:${config.port}`);
      resolve();
    });
  });
}

function buildInfo(built: BuiltAgent, config: AgentConfig) {
  const serverNames = Object.keys(config.mcpServers);
  const mcpServers = serverNames.map((name) => {
    const s = config.mcpServers[name] as { transport?: string; url?: string; command?: string; args?: string[] };
    const isHttp = typeof s.url === "string";
    return {
      name,
      transport: s.transport ?? (isHttp ? "http" : "stdio"),
      target: isHttp ? s.url : [s.command, ...(s.args ?? [])].join(" "),
      tools: built.toolNames.filter((t) => t.startsWith(`${name}__`)),
    };
  });
  const fromServer = new Set(serverNames);
  const customTools = built.toolNames.filter((t) => {
    const i = t.indexOf("__");
    return i < 0 || !fromServer.has(t.slice(0, i));
  });
  return {
    model: config.model,
    modelSettings: config.modelSettings ?? null,
    systemPrompt: config.systemPrompt,
    sandbox: { enabled: config.sandbox.enabled, rootDir: config.sandbox.rootDir ?? null },
    builtins: config.builtins,
    toolCount: built.toolNames.length,
    mcpServers,
    customTools,
    subagents: config.subagents.map((s) => ({ name: s.name, description: s.description, tools: s.tools ?? null })),
    tasks: Object.entries(config.tasks).map(([name, t]) => ({
      name,
      description: t.description ?? null,
      variables: templateVars(t.prompt),
      structured: t.responseSchema != null,
    })),
  };
}

function templateVars(template: string): string[] {
  const vars = new Set<string>();
  for (const m of template.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) vars.add(m[1]);
  return [...vars];
}

function toMessages(body: unknown): ModelMsg[] {
  const b = (body ?? {}) as Record<string, unknown>;
  if (Array.isArray(b.messages)) return b.messages as ModelMsg[];
  if (typeof b.input === "string") return [{ role: "user", content: b.input }];
  throw new Error('Request body must include "messages" (array) or "input" (string)');
}
```

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/stream-events.ts src/server.ts tests/stream-events.test.ts
git commit -m "feat: HTTP server and stream-event mapping"
```

---

### Task 13: Bootstrap (`src/index.ts`)

**Files:**
- Create: `src/index.ts` (overwrite the old one)
- (No new test — exercised by the smoke run in Task 14.)

**Interfaces:**
- Consumes: `loadConfig`, `buildAgent`, `startServer`.

- [ ] **Step 1: Implement `src/index.ts`**

```ts
import "dotenv/config";
import { loadConfig } from "./config.js";
import { buildAgent } from "./agent.js";
import { startServer } from "./server.js";

async function main() {
  const config = await loadConfig();
  const built = await buildAgent(config);
  await startServer(built, config);

  const shutdown = async (signal: string) => {
    console.log(`\n[shutdown] received ${signal}, closing MCP clients...`);
    try {
      await built.closeMcp();
    } catch (err) {
      console.error("[shutdown] error closing MCP clients:", err);
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[fatal]", err);
  process.exit(1);
});
```

- [ ] **Step 2: Typecheck the whole project**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/index.ts
git commit -m "feat: bootstrap on AI SDK engine with MCP shutdown"
```

---

### Task 14: Example tool, config example, docs, UI verification, full test pass

**Files:**
- Overwrite: `tools/example-tool.js`
- Overwrite: `config.example.json`
- Overwrite: `config.json`
- Modify: `.env.example`
- Modify: `README.md`
- Verify/modify: `public/agent.html`

**Interfaces:**
- Produces: a runnable example config and updated docs with no LangChain references.

- [ ] **Step 1: Rewrite `tools/example-tool.js` as an AI SDK tool**

```js
import { tool } from "ai";
import { z } from "zod";

export const add_numbers = tool({
  description: "Add two numbers and return their sum.",
  inputSchema: z.object({ a: z.number(), b: z.number() }),
  execute: async ({ a, b }) => ({ sum: a + b }),
});
```

- [ ] **Step 2: Rewrite `config.example.json` and `config.json` to the new schema**

```json
{
  "model": "google:gemini-2.5-flash",
  "modelSettings": { "temperature": 0 },
  "systemPrompt": "You are gr-agent, a helpful research assistant. Use the available tools to answer accurately. Cite sources when you use them.",
  "maxSteps": 50,
  "builtins": { "planning": true, "filesystem": true },
  "mcpServers": {
    "filesystem": {
      "transport": "stdio",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/workspace"]
    }
  },
  "tools": ["./tools/example-tool.js"],
  "sandbox": true,
  "subagents": [],
  "tasks": {
    "summarize": {
      "description": "Summarize a block of text in 2-3 sentences.",
      "prompt": "Summarize the following text in 2-3 concise sentences:\n\n{{text}}"
    },
    "sentiment": {
      "description": "Classify the sentiment of a text and return a structured verdict.",
      "prompt": "Analyze the sentiment of the following text, then return the structured result.\n\n{{text}}",
      "responseSchema": {
        "type": "object",
        "properties": {
          "sentiment": { "type": "string", "enum": ["positive", "negative", "neutral"] },
          "confidence": { "type": "number" },
          "summary": { "type": "string" }
        },
        "required": ["sentiment", "confidence", "summary"]
      }
    }
  },
  "host": "0.0.0.0",
  "port": 8080
}
```

- [ ] **Step 3: Update `.env.example`**

Set provider keys and the new MODEL default. Replace the file contents with:

```
# Pick one provider and set its key; MODEL is "provider:model".
MODEL=google:gemini-2.5-flash
GOOGLE_API_KEY=
ANTHROPIC_API_KEY=
OPENAI_API_KEY=

# Optional overrides
# CONFIG_PATH=config.json
# SYSTEM_PROMPT=
# HOST=0.0.0.0
# PORT=8080
# SANDBOX=true
# SANDBOX_ROOT=/workspace
# MCP_SERVERS={"web":{"transport":"http","url":"https://example.com/mcp"}}
```

- [ ] **Step 4: Update `README.md`**

Replace LangGraph/DeepAgents references with the AI SDK. Specifically: the intro line ("built on the Vercel AI SDK"), the provider id examples (`google:`, `anthropic:`, `openai:`), the config table (add `modelSettings`, `maxSteps`, `builtins`; note `model` uses AI SDK ids), and the "How it works" diagram (replace `createDeepAgent` with "agent engine (generateText/streamText)"). Search the file for `DeepAgents`, `LangGraph`, `langchain`, `initChatModel`, `google-genai` and replace/remove each.

Run: `grep -niE 'deepagents|langgraph|langchain|initchatmodel|google-genai' README.md`
Expected: no matches.

- [ ] **Step 5: Verify the browser UI still matches**

Read `public/agent.html`. Confirm it consumes the NDJSON events `token` / `tool` / `tool_result` / `done` / `error` (preserved by `partToEvent`) and the `/agent/info` fields used (`model`, `mcpServers`, `customTools`, `subagents`, `tasks`, `sandbox`, `systemPrompt`). If it reads a field that was renamed (e.g. it expected `modelOptions` — now `modelSettings`), update the HTML to the new field name. Make the minimal change needed; do not redesign the UI.

- [ ] **Step 6: Repo-wide LangChain reference check**

Run: `grep -rniE 'deepagents|langgraph|@langchain|langchain|initchatmodel' src tools public README.md config.json config.example.json .env.example`
Expected: no matches. Fix any that appear.

- [ ] **Step 7: Full test + typecheck pass**

Run: `npm test && npm run typecheck`
Expected: all tests pass; no type errors.

- [ ] **Step 8: Manual smoke (requires a provider key)**

Run (with a real key in `.env`): `npm run dev`, then in another shell:
- `curl -s localhost:8080/health` → JSON with `model`, `tools` (incl. `write_todos`, `add_numbers`), `tasks`.
- `curl -s -X POST localhost:8080/run/summarize -H 'content-type: application/json' -d '{"text":"The quick brown fox jumps over the lazy dog repeatedly."}'` → `completed` with `output`.
- `curl -s -X POST localhost:8080/run/sentiment -H 'content-type: application/json' -d '{"text":"I love this product!"}'` → `completed` with a `verdict` object.
- Open `http://localhost:8080/agent`, send "Add 2 and 3 using your tool" → streams a token answer and an `add_numbers` tool chip.

Expected: all succeed. If a provider key is unavailable, note this step as skipped (the `npm test` suite already covers the engine via a mock model).

- [ ] **Step 9: Commit**

```bash
git add tools/example-tool.js config.example.json config.json .env.example README.md public/agent.html
git commit -m "docs: AI SDK example tool, config, README, and UI verification"
```

---

## Self-Review

**Spec coverage:**
- Generic config-driven agent → Tasks 3, 10, 13. ✓
- Model `provider:model` + settings → Tasks 2, 3, 10. ✓
- MCP (stdio + http/sse) + prefixing → Task 5. ✓
- Custom tools → Task 4. ✓
- Subagents (scoped tools, own model) → Tasks 9, 10. ✓
- Planning built-in → Task 6. ✓
- Filesystem built-in (virtual) → Task 7. ✓
- Shell sandbox built-in → Task 8. ✓
- Tasks + `{{templates}}` + structured `verdict` → Tasks 3, 10, 11. ✓
- HTTP API (all endpoints) → Task 12. ✓
- Browser UI preserved → Tasks 12 (mapping), 14 (verify). ✓
- Streaming (token + tool events) → Tasks 10, 12. ✓
- No LangChain references → Global constraint + Task 14 grep. ✓

**Placeholder scan:** No TBD/TODO; every code step shows full code; every test step shows assertions.

**Type consistency:** `BuiltAgent` carries `{ agent, toolNames, closeMcp }` consistently (Tasks 10, 12, 13). `AgentEngine.invoke(messages, opts?)`/`stream(messages)` used identically in Tasks 10–12. `NormalizedPart` produced in Task 10 and consumed by `partToEvent` in Task 12 with matching variants. `RunResult.{text,output,steps}` produced in Task 10, consumed in Task 11. `ToolSet` (re-exported from Task 4) used by Tasks 5–10.

**Version-sensitive items (flagged inline, with fallbacks):** MCP import/transport shape (Task 5 Step 5), `MockLanguageModelV2`/`fullStream` text-part field name (Task 10 Step 4), `Output`/`jsonSchema`/`ModelMessage` imports (Task 10 Step 5). Each instructs reconciling against installed types without changing exported signatures.
