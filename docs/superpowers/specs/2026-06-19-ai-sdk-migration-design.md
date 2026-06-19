# gr-agent: Migrate from LangGraph DeepAgents to Vercel AI SDK

**Date:** 2026-06-19
**Status:** Approved design

## Goal

Replace the LangGraph DeepAgents implementation of gr-agent with one built entirely
on the Vercel AI SDK (`ai` v5). User-visible functionality stays the same; the
implementation is a full rewrite with **zero** references to `langchain`,
`langgraph`, `@langchain/*`, or `deepagents`. The config schema is redesigned to be
AI SDK-idiomatic (no backward compatibility required).

## What "same functionality" means

The rewrite must preserve every capability the current agent exposes:

- A **generic, config-driven agent**: one image specialized at deploy time via a
  JSON config file plus environment overrides.
- **Model** selected by a `provider:model` string across Google, Anthropic, OpenAI,
  with tunable settings (temperature, max tokens, …).
- **MCP servers** (stdio + http/sse) whose tools are auto-loaded and name-prefixed
  per server.
- **Custom tools** loaded from local JS/TS modules.
- **Subagents**: named specialists the main agent can delegate to, each optionally
  scoped to a subset of tools and its own model.
- **Deep-agent built-ins** (full parity): a planning tool (`write_todos`), a
  filesystem toolset (`ls`/`read_file`/`write_file`/`edit_file`), and a shell
  **sandbox** that operates on the container.
- **Tasks**: named, triggerable jobs with `{{placeholder}}` prompt templates and an
  optional `responseSchema` that forces a structured, machine-readable `verdict`.
- **HTTP API**: `/health`, `/agent`, `/agent/info`, `/agent/stream`, `/run/:task`,
  `/runs/:id`, `/invoke`, `/stream`.
- **Browser UI** at `/agent` for prompting and watching the agent stream tokens and
  tool activity.
- **Streaming**: token-level text plus tool-call / tool-result events.

## Non-goals

- No backward compatibility with the old config schema or the old `provider:model`
  prefixes (e.g. `google-genai:`).
- No new providers beyond Google, Anthropic, OpenAI.
- No persistence layer (runs remain in an in-memory registry, as today).
- No auth (intended for a closed cluster, as today).

## Architecture

```
config.json / env ──► loadConfig ──► buildAgent ─┬─► providers (registry → model + settings)
                                                 ├─► mcp servers → tools (name-prefixed)
                                                 ├─► custom tool modules → tools
                                                 ├─► builtins (planning, filesystem, sandbox)
                                                 └─► subagents → `task` tool
                                                          │
                                                          ▼
                                                   agent engine { invoke, stream }
                                                          │
                                          HTTP server ── browser UI (/agent)
                                                     └── API (/run, /invoke, /stream, …)
```

### Dependencies

Remove: `@langchain/anthropic`, `@langchain/core`, `@langchain/google-genai`,
`@langchain/mcp-adapters`, `@langchain/openai`, `langchain`, `deepagents`.

Add: `ai` (v5), `@ai-sdk/google`, `@ai-sdk/anthropic`, `@ai-sdk/openai`, and the AI
SDK MCP client + stdio transport (verify exact import path against the installed
version — either `experimental_createMCPClient` from `ai` with
`Experimental_StdioMCPTransport` from `ai/mcp-stdio`, or `createMCPClient` from
`@ai-sdk/mcp`).

Keep: `zod`, `express`, `dotenv`, `tsx`, `typescript`, `@types/*`.

## Components

### `src/providers.ts`

Builds a provider registry and resolves the configured model.

- `createProviderRegistry({ google: createGoogle({ apiKey }), anthropic: createAnthropic({ apiKey }), openai: createOpenAI({ apiKey }) })`.
- `resolveModel(modelId: string)` → `registry.languageModel(modelId)`; `modelId` is a
  native AI SDK id such as `google:gemini-2.5-flash`, `anthropic:claude-sonnet-4-6`,
  `openai:gpt-4o`.
- Model settings (`temperature`, `maxOutputTokens`, `topP`, …) are **not** baked into
  the model object; they are passed at call time to `generateText`/`streamText`.

**Dependencies:** the three `@ai-sdk/*` providers, `ai`. **Used by:** `agent.ts`.

### `src/config.ts`

New Zod schema (redesigned) + loader. Schema:

```jsonc
{
  "model": "google:gemini-2.5-flash",
  "modelSettings": { "temperature": 0 },        // optional; temperature/maxOutputTokens/topP/...
  "systemPrompt": "You are a helpful assistant.",
  "maxSteps": 50,                                // agent-loop bound; default 50
  "builtins": { "planning": true, "filesystem": true },  // each defaults true
  "sandbox": { "enabled": false, "rootDir": "...", "timeout": ..., "maxOutputBytes": ..., "env": {...}, "inheritEnv": true },
  "mcpServers": { "<name>": { "transport": "stdio"|"sse"|"http", ... } },
  "tools": ["./tools/example-tool.js"],
  "subagents": [ { "name", "description", "systemPrompt", "tools": [...], "model": "..." } ],
  "tasks": { "<name>": { "description", "prompt", "responseSchema": {...} } },
  "host": "0.0.0.0",
  "port": 8080
}
```

- `sandbox` accepts `true`/`false` or an options object (transformed to a normalized
  object), as today.
- `builtins.filesystem` controls the virtual filesystem tools; when `sandbox.enabled`
  is true, file tools operate on the real container filesystem instead of the virtual
  store.
- Env overrides (same spirit as today): `MODEL`, `SYSTEM_PROMPT` (value or file path),
  `HOST`, `PORT`, `SANDBOX`, `MCP_SERVERS` (JSON). Relative `tools` paths resolve
  against the config file's directory.

**Dependencies:** `zod`, `node:fs`. **Used by:** `index.ts`, `agent.ts`, `server.ts`.

### `src/mcp.ts`

Creates one AI SDK MCP client per configured server and aggregates their tools.

- stdio servers use the stdio transport (command/args/env/cwd); http/sse servers use a
  URL transport with optional headers.
- After `client.tools()`, **prefix each tool name** with `"<server>__"` to preserve
  cross-server collision avoidance (the AI SDK does not prefix by default). Tools are
  re-keyed in the returned `ToolSet`.
- Returns the aggregated `ToolSet` plus a `close()` that closes every client (so
  `index.ts` shutdown stays simple). Returns empty + no-op close when no servers.

**Dependencies:** AI SDK MCP client. **Used by:** `agent.ts`, `index.ts`.

### `src/tools.ts`

Loads custom AI SDK tools from local modules. Same discovery shapes as today
(`default`, `tools` export, or individual named exports). A "tool" is now an AI SDK
tool: an object with a `description`/`inputSchema` (or `parameters`) and an `execute`
function. Returns a `ToolSet` keyed by tool name.

**Dependencies:** `node:url`, `ai` (types). **Used by:** `agent.ts`.

### `src/builtins/` — deep-agent built-ins (full parity)

Each file exports a **factory** that returns an AI SDK `ToolSet`. Factories that need
mutable state (planning, virtual filesystem) close over a **per-run state object**
created fresh for each `invoke`/`stream` call.

- **`planning.ts`** — `write_todos` tool. Maintains a per-run todo list (array of
  `{ content, status }`); the tool replaces/updates the list and returns the current
  state, mirroring DeepAgents' planning tool. Read access is implicit (the model sees
  the returned list in the tool result).
- **`filesystem.ts`** — virtual in-memory filesystem tools `ls`, `read_file`,
  `write_file`, `edit_file` over a per-run `Map<path, content>`. Used when
  `builtins.filesystem` is on and `sandbox` is off.
- **`sandbox.ts`** — the `LocalShellBackend` equivalent. `execute_bash` runs commands
  via `node:child_process` in `rootDir`, honoring `timeout`, `maxOutputBytes`,
  `env`/`inheritEnv`; plus real-filesystem `ls`/`read_file`/`write_file`/`edit_file`
  scoped to `rootDir`. Active when `sandbox.enabled`. When the sandbox is on, its file
  tools take the place of the virtual ones.
- **`subagents.ts`** — a `task` tool. Its input selects a subagent by name and passes a
  prompt; it recursively runs a nested agent loop (`generateText` with `stopWhen`)
  using that subagent's scoped tools, its own system prompt, and optionally its own
  model, then returns the subagent's final text. Subagents do not get the `task` tool
  themselves (no infinite recursion).

**Dependencies:** `ai`, `zod`, `node:child_process`, `node:fs`. **Used by:** `agent.ts`.

### `src/agent.ts` — the agent engine

`buildAgent(config)` assembles everything and returns:

```ts
interface BuiltAgent {
  agent: AgentEngine;                       // free-text output
  taskConfigs: Map<string, TaskRunConfig>;  // per-task structured-output config
  closeMcp: () => Promise<void>;
  toolNames: string[];
}

interface AgentEngine {
  invoke(input, opts?): Promise<RunResult>;       // { text, output?, steps }
  stream(input, opts?): AsyncIterable<StreamPart>; // wraps streamText fullStream
}
```

Internals:

- Aggregate the static toolset once: MCP tools + custom tools + (optionally) the
  `task` tool for subagents. Planning/filesystem/sandbox tools are **rebuilt per run**
  because they close over per-run state, then merged with the static tools for that
  call.
- `invoke` runs `generateText({ model, ...modelSettings, system, messages, tools, stopWhen: stepCountIs(maxSteps) })`. For a task with a `responseSchema`, also pass
  `experimental_output: Output.object({ schema: jsonSchema(responseSchema) })` and
  surface the parsed result as the run's `output`/`verdict`.
- `stream` runs `streamText(...)` and yields normalized parts derived from
  `fullStream` (text deltas, tool-calls, tool-results, finish, error).
- Structured-output tasks are represented as `TaskRunConfig` (system prompt override is
  not needed; the response schema + the rendered prompt are enough) rather than
  pre-compiled agents.

**Dependencies:** `ai`, `providers.ts`, `mcp.ts`, `tools.ts`, `builtins/*`.
**Used by:** `index.ts`, `server.ts` (via `BuiltAgent`), `runner.ts`.

### `src/runner.ts`

Mostly unchanged in spirit:

- `RunRegistry` (in-memory, trimmed) — unchanged.
- `renderTemplate` — unchanged.
- `executeRun(engine, task, record)` — calls `engine.invoke` with the rendered prompt;
  sets `record.output` to the final text, `record.verdict` to the structured `output`
  when the task has a `responseSchema`, and `record.result` to a serializable summary
  (`{ text, steps }`) instead of a LangGraph end state.
- `postCallback` — unchanged.

**Dependencies:** `node:crypto`, `agent.ts` types. **Used by:** `server.ts`.

### `src/server.ts`

Same endpoints and behavior as today. The only meaningful change is the streaming
mapping: instead of parsing LangGraph chunk shapes, read the engine's normalized
stream parts and emit the same NDJSON event contract the browser UI already consumes:

| AI SDK part   | NDJSON event                                  |
|---------------|-----------------------------------------------|
| `text`        | `{ type: "token", text }`                     |
| `tool-call`   | `{ type: "tool", name, args }`                |
| `tool-result` | `{ type: "tool_result", name, content }`      |
| finish        | `{ type: "done" }`                            |
| error         | `{ type: "error", message }`                  |

`/agent/info` returns the same sanitized snapshot (model, mcp servers + their tools,
custom tools, subagents, tasks, sandbox), recomputed from the new config shape.

**Dependencies:** `express`, `runner.ts`, `agent.ts`, `config.ts`. **Used by:**
`index.ts`.

### `src/index.ts`

Bootstrap: `loadConfig` → `buildAgent` → `startServer`; on SIGINT/SIGTERM, call
`built.closeMcp()` and exit. No LangChain imports.

### `public/agent.html`

Kept. Because the NDJSON event contract is preserved, the front-end needs no change
(verify the `/agent/info` field names it reads still match; adjust the UI only if a
field was renamed in the config redesign).

### `tools/example-tool.js`

Rewritten as an AI SDK tool (e.g. `add_numbers` via `tool({ description, inputSchema:
z.object({ a, b }), execute })`).

### Docs

Update `README.md`, `config.example.json`, and `.env.example` to the new config schema
and AI SDK provider ids. Remove DeepAgents/LangGraph references.

## Data flow

1. **Trigger** `POST /run/:task` with template vars → `renderTemplate` → `executeRun`
   → `engine.invoke` → multi-step `generateText` loop (tools, built-ins, subagents) →
   final text (+ structured `output` if `responseSchema`) → `RunRecord`.
2. **Freeform stream** `POST /agent/stream` → `engine.stream` → `streamText` →
   normalized parts → NDJSON events → browser UI renders tokens + tool chips.
3. **Per run**, fresh planning + filesystem state is created so concurrent runs do not
   share todos or virtual files.

## Error handling

- Missing template variables → `renderTemplate` throws → `executeRun` records
  `failed` with the message (unchanged behavior).
- Model/provider errors and tool execution errors → caught per request; `/run` returns
  500 with the message, streaming emits an `error` event then `done`/close.
- Sandbox command failures (non-zero exit, timeout, truncation) → returned to the model
  as tool output (stdout/stderr/exit code), not thrown, so the agent can react.
- MCP connection failure at startup → surfaced as a fatal error (server does not start
  with a half-configured toolset), matching today's eager load.

## Testing

Unit:
- `providers.ts`: `provider:model` string resolves to the right provider; unknown
  provider errors clearly.
- `mcp.ts`: tool names are prefixed `<server>__<tool>`; aggregate `close()` closes all.
- `config.ts`: schema defaults, sandbox boolean/object normalization, env overrides,
  relative tool-path resolution.
- JSON-Schema → structured output: a `responseSchema` produces a parsed `output`
  matching the schema.
- `runner.ts`: `renderTemplate` placeholder fill + missing-var error.
- builtins: `write_todos` updates per-run state; virtual fs `write_file`/`read_file`/
  `edit_file`/`ls` round-trip; sandbox `execute_bash` returns stdout/exit code and
  honors timeout; `task` dispatches to the right subagent with scoped tools.

Integration smoke (against a mock/echo model where possible):
- `GET /health` reports model/tools/tasks/sandbox.
- `POST /run/:task` without `responseSchema` returns final text.
- `POST /run/:task` with `responseSchema` returns a `verdict`.
- `POST /agent/stream` emits `token` then `done`.

## Open items to verify at implementation time

- Exact MCP client import path and http/streamable transport construction in the
  installed `ai` version.
- That `experimental_output` (`Output.object`) composes with `tools` + multi-step
  `stopWhen` in the installed version; if not, fall back to a final `generateObject`
  pass after the tool loop.
- `fullStream` part field names (`input` vs `args`, `output` vs `result`) against the
  installed version; the server mapping reads whichever the version emits.
