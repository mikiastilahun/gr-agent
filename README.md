# gr-agent

A generic, deployment-configurable agent built on [LangGraph DeepAgents](https://docs.langchain.com/oss/javascript/deepagents/overview).

One image, many agents. Everything that makes an agent specific — its **model
provider**, **system prompt**, **MCP servers**, **custom tools**, **subagents**,
and **tasks** — is supplied as configuration at deploy time. Nothing is baked in.

It ships with a built-in **browser UI** at `/agent` for prompting the agent and
watching it work, plus an HTTP API for triggering it programmatically.

---

## Quick start

The fastest path — Docker, talking to Gemini, with the bundled example config:

```bash
# 1. A config to run with (the repo ships a working example).
cp config.example.json config.json

# 2. Build and run. Mount the config (and tool modules it references); pass a key.
docker build -t gr-agent .
docker run --rm -p 8080:8080 \
  -e MODEL=google-genai:gemini-3.5-flash \
  -e GOOGLE_API_KEY=your_key_here \
  -v "$PWD/config.json:/app/config.json:ro" \
  -v "$PWD/tools:/app/tools:ro" \
  gr-agent

# 3. Open the UI
open http://localhost:8080/agent      # macOS (or just visit the URL)
```

> **Two mounts, on purpose.** The image bundles the server and the UI, but the
> **`config.json`** and any **custom tool modules** it references (`./tools`) are
> mounted at run time so the image stays generic. If your config's `tools` list is
> empty you can drop the `./tools` mount.

Swap the provider any time by changing `MODEL` and the matching key env var
(`GOOGLE_API_KEY`, `ANTHROPIC_API_KEY`, or `OPENAI_API_KEY`).

---

## The browser UI (`/agent`)

Open **`http://localhost:8080/agent`**. Three things in one screen:

**1. Freeform prompt (main panel).** Type a prompt, press **Send** (or
⌘/Ctrl+Enter). The answer streams in token by token, and every tool the agent
calls shows up as a chip with its arguments and result — so you can watch it
think, call tools, and conclude. Each send is an independent single-turn run (no
conversation memory).

**2. Details sidebar (left).** A live, read-only snapshot of what's loaded:
model + options, sandbox status, each **MCP server** (transport, target, and the
tools it contributed), **custom tools**, **subagents**, **tasks**, and the system
prompt. Toggle it with **Hide details**. Secrets (MCP auth headers, sandbox/env
values) are never shown.

**3. Task runner (sidebar → Tasks).** Each configured task appears as a card
with a field per template variable and a **Run task** button. Running it triggers
`POST /run/:task` and shows the result in the log — including the structured
**verdict** block for tasks that declare a `responseSchema`. (Tasks run
synchronously, so you get the full result at once rather than streamed.)

### Try it

With the example config (Gemini + filesystem MCP + `add_numbers` tool + sandbox):

- **Custom tool** — `Add 128 and 4096 using your tool.`
- **Filesystem MCP** — `Create /workspace/notes.txt containing "hello", then read it back and list the directory.`
- **Sandbox shell** — `Run uname -a and python3 --version and report the output.`
- **Multi-step** — `Write a Python script to /workspace that prints the first 10 Fibonacci numbers, run it, and show the output.`
- **Tasks** — in the sidebar, paste a paragraph into **summarize**, or a review into
  **sentiment** (structured) and hit **Run task**.

---

## Runtime context

Give the agent **context** — values it should know about for every request, such
as the organization, environment, or the current user. Context reaches the agent
two ways at once:

- It's folded into the **system prompt** (the model sees it).
- It's exposed to **tools** via `runtime.context` (code can read it).

### Static context (config)

Set defaults in `config.json`:

```json
{
  "context": { "organization": "Acme Corp", "environment": "production" }
}
```

By default these are appended to the system prompt as a `## Context` block. To
control the wording (or to keep a key out of the prompt while still exposing it
to tools), set a template:

```json
{
  "contextTemplate": "You are operating for {{organization}} ({{environment}})."
}
```

Optionally validate context with a JSON Schema (`required`, per-property `type`,
and `enum` are enforced; extra keys are allowed):

```json
{
  "contextSchema": {
    "type": "object",
    "properties": { "environment": { "type": "string", "enum": ["production", "staging"] } },
    "required": ["organization"]
  }
}
```

You can also merge static context at deploy time via the `CONTEXT` env var:
`CONTEXT='{"environment":"staging"}'`.

### Dynamic context (per request)

Every endpoint accepts an optional `context` object, deep-merged over the static
context (request keys win):

```bash
curl -X POST localhost:8080/run/summarize \
  -H 'content-type: application/json' \
  -d '{"text":"...", "context": {"userId":"user-123","environment":"staging"}}'
```

Invalid context (failing `contextSchema`) returns **400** before the model runs.

### Reading context in a tool

The bundled `tools/whoami-tool.js` shows the pattern — the second argument to a
tool is the runtime:

```js
export const whoami = tool(
  async (_input, runtime) => JSON.stringify(runtime?.context ?? {}),
  { name: "whoami", description: "Return the current runtime context as JSON.", schema: z.object({}) },
);
```

---

## How it works

```
config.json / env  ──►  loadConfig  ──►  buildAgent ─┬─► MCP servers → tools
                                                     ├─► custom tool modules → tools
                                                     ├─► model (provider:model)
                                                     └─► subagents
                                                          │
                                                          ▼
                                                   createDeepAgent
                                                          │
                                                          ▼
                                       HTTP server  ──  browser UI (/agent)
                                                     └─  API (/run, /invoke, /stream, …)
```

---

## Configuration

Configuration comes from a JSON file (`CONFIG_PATH`, default `./config.json`)
with environment-variable overrides on top. See
[`config.example.json`](./config.example.json) and [`.env.example`](./.env.example).

| Field | Description |
|-------|-------------|
| `model` | `provider:model` string. Defaults to `google-genai:gemini-3.5-flash`. Others: `anthropic:claude-sonnet-4-6`, `openai:gpt-4o`. |
| `modelOptions` | Optional params (`temperature`, `maxTokens`, …) passed via `initChatModel`. |
| `systemPrompt` | The agent's system instructions. |
| `mcpServers` | Map of name → MCP server config (`stdio` subprocess or `http`/`sse` endpoint). Their tools are auto-loaded and prefixed `name__tool`. |
| `tools` | Paths to local JS/TS modules exporting LangChain tools (resolved relative to the config file). |
| `subagents` | Named specialist agents the main agent can delegate to; each can be scoped to a subset of tools. |
| `tasks` | Named, triggerable jobs (prompt template + optional `responseSchema`). See [Triggering tasks](#triggering-tasks). |
| `sandbox` | `true` (or an options object) to give the agent shell + filesystem access to its container. See [Sandbox](#sandbox). |
| `host` / `port` | HTTP bind address (defaults `0.0.0.0:8080`). |

A minimal working config:

```jsonc
{
  "model": "google-genai:gemini-3.5-flash",
  "systemPrompt": "You are a helpful assistant.",
  "mcpServers": {
    // Points at a directory that exists in the container. The image roots the
    // sandbox at /workspace, so use that (not a path that isn't mounted).
    "filesystem": {
      "transport": "stdio",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/workspace"]
    }
  },
  "tools": ["./tools/example-tool.js"],
  "sandbox": true,
  "tasks": {
    "summarize": {
      "description": "Summarize a block of text in 2-3 sentences.",
      "prompt": "Summarize the following text in 2-3 concise sentences:\n\n{{text}}"
    }
  }
}
```

### Environment overrides

These win over the config file, so the same config can be re-pointed per deploy:

- `MODEL` — overrides `model` (set the provider and model at run time).
- `SYSTEM_PROMPT` — inline string **or** a path to a file containing the prompt.
- `MCP_SERVERS` — a JSON object merged over `mcpServers`.
- `SANDBOX` — `true`/`false` to toggle the sandbox without editing the file.
- `HOST`, `PORT`, `CONFIG_PATH`.
- Provider keys: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, …

---

## Running

### Local (dev)

```bash
npm install
cp config.example.json config.json   # edit for your deployment
cp .env.example .env                  # add your provider API key
npm run dev                           # tsx watch; or: npm run build && npm run serve
```

Then open `http://localhost:8080/agent`.

### Docker (compose)

`docker-compose.yml` mounts `config.json` **and** `tools/`, and reads the model +
key from the environment:

```bash
# Defaults to Gemini; supply the matching key (via shell env or a .env file):
GOOGLE_API_KEY=... docker compose up --build

# Or pick a different model/provider at run time:
MODEL=anthropic:claude-sonnet-4-6 ANTHROPIC_API_KEY=sk-... docker compose up --build
```

### Docker (plain)

```bash
docker build -t gr-agent .
docker run --rm -p 8080:8080 \
  -e MODEL=openai:gpt-4o \
  -e OPENAI_API_KEY=sk-... \
  -v "$PWD/config.json:/app/config.json:ro" \
  -v "$PWD/tools:/app/tools:ro" \
  gr-agent
```

> Mount `./tools` only if your config references custom tool modules. The UI
> (`public/`) is baked into the image — no mount needed.

---

## HTTP API

The server is intended for a **closed cluster — there is no authentication.**

| Method & path | Purpose |
|---------------|---------|
| `GET /agent` | The browser UI. |
| `GET /agent/info` | Sanitized snapshot of what's loaded (model, MCP servers, tools, subagents, tasks). Powers the sidebar. |
| `POST /agent/stream` | UI-friendly stream of one freeform prompt — tagged NDJSON events (see below). |
| `GET /health` | Liveness + a summary of model/tools/subagents/tasks/sandbox. Used by the Docker healthcheck. |
| `POST /run/:task` | Trigger a named task. The main programmatic entrypoint. |
| `GET /runs/:id` | Poll an async run by its `runId`. |
| `POST /invoke` | Run the agent with raw messages/input; returns the full end state. |
| `POST /stream` | Stream raw LangGraph `updates` as NDJSON (lower-level than `/agent/stream`). |

`/invoke`, `/stream`, and `/agent/stream` accept either a full `messages` array
or the shorthand `{"input": "..."}`.

### `POST /agent/stream` event protocol

One JSON object per line (NDJSON). The UI renders these directly:

```jsonc
{"type":"token","text":"..."}                       // assistant text delta
{"type":"tool","name":"add_numbers","args":{...}}   // a tool call started
{"type":"tool_result","name":"add_numbers","content":"42"}
{"type":"done"}                                      // stream finished
{"type":"error","message":"..."}                     // something failed
```

Consume it from anywhere, not just the browser:

```bash
curl -N -X POST localhost:8080/agent/stream \
  -H 'content-type: application/json' \
  -d '{"input":"Add 21 and 21, then reply with just the number."}'
```

---

## Triggering tasks

A **task** is a named prompt template whose `{{placeholders}}` are filled from the
trigger payload — the way a generic agent is pointed at a specific job. Define
them under `tasks` in config:

```jsonc
"tasks": {
  "summarize": {
    "description": "Summarize a block of text in 2-3 sentences.",
    "prompt": "Summarize the following text in 2-3 concise sentences:\n\n{{text}}"
  }
}
```

Trigger it (or use the **Tasks** cards in the UI):

```bash
# Synchronous: runs to completion, returns the run record.
curl -X POST localhost:8080/run/summarize \
  -H 'content-type: application/json' \
  -d '{"text": "Long article text here..."}'

# Fire-and-forget: returns 202 + { runId } immediately. The result is POSTed to
# callbackUrl when done, and is also retrievable at GET /runs/:runId.
curl -X POST localhost:8080/run/summarize \
  -H 'content-type: application/json' \
  -d '{"text": "...", "async": true, "callbackUrl": "http://orchestrator/done"}'

# Poll an async run
curl localhost:8080/runs/<runId>
```

A run record looks like:

```json
{ "runId": "…", "task": "summarize", "status": "completed",
  "input": { "text": "..." },
  "output": "The article explains …",
  "verdict": null,
  "result": { "messages": [ … ] } }
```

`output` is the agent's final text; `verdict` is the structured result (present
only when the task declares a `responseSchema`); `result` is the full LangGraph
end state. Any body key other than `async`/`callbackUrl` becomes a template
variable. Referencing a `{{variable}}` the payload didn't supply is an error
(it never silently sends a literal `{{...}}` to the model).

### Structured verdicts

Add a `responseSchema` (a JSON Schema object) and the agent is forced to return a
value matching it — surfaced as `verdict`. Use this when an orchestrator needs a
machine-readable result instead of prose:

```jsonc
"sentiment": {
  "description": "Classify the sentiment of a text.",
  "prompt": "Analyze the sentiment of the following text, then return the structured result.\n\n{{text}}",
  "responseSchema": {
    "type": "object",
    "properties": {
      "sentiment":  { "type": "string", "enum": ["positive", "negative", "neutral"] },
      "confidence": { "type": "number" },
      "summary":    { "type": "string" }
    },
    "required": ["sentiment", "confidence", "summary"]
  }
}
```

```bash
curl -X POST localhost:8080/run/sentiment \
  -H 'content-type: application/json' \
  -d '{"text": "Best support experience I have ever had."}'
# → verdict: { "sentiment": "positive", "confidence": 1, "summary": "…" }
```

Tasks without a `responseSchema` just return free-text `output`.

---

## Sandbox

Set `sandbox: true` (or `SANDBOX=true`) to give the agent **shell and filesystem
tools that act on the container it runs in** (deepagents' `LocalShellBackend`).
The agent can then run commands, install packages, read/write files, and use the
pre-installed CLI tooling to achieve its goal. The Docker container is the
isolation boundary — this is meant to run in a disposable container, not on a
host you care about.

```jsonc
// shorthand
"sandbox": true

// or with options
"sandbox": {
  "enabled": true,
  "rootDir": "/workspace",   // default: $SANDBOX_ROOT (=/workspace in the image)
  "timeout": 120,             // max seconds per shell command
  "maxOutputBytes": 100000,
  "inheritEnv": true          // expose this process's env (incl. PATH) to the shell
}
```

`inheritEnv: true` is the default because most commands need `PATH`; note it also
exposes the process env (e.g. provider API keys) to commands the agent runs.

When enabled, the agent gains a shell tool plus filesystem tools operating on
`rootDir`.

### What's in the image

The Docker image is batteries-included so the sandboxed agent and common MCP
servers work with no runtime downloads:

- **CLI tools:** `git`, `curl`, `ripgrep` (`rg`), `jq`, `python3`, `pip`.
- **Pre-installed MCP servers** (reference by command name in `mcpServers`):
  - node: `@modelcontextprotocol/server-filesystem`, `-memory`,
    `-sequential-thinking`, `-everything`
  - python: `mcp-server-fetch`, `mcp-server-git`, `mcp-server-time`

```jsonc
// uses the baked-in server — no npx download
"mcpServers": {
  "memory": { "transport": "stdio", "command": "mcp-server-memory" },
  "fetch":  { "transport": "stdio", "command": "mcp-server-fetch" }
}
```

---

## Custom tools

Drop a module next to your config and reference it from `tools`. The loader
accepts a default export, a `tools` array export, or named tool exports — see
[`tools/example-tool.js`](./tools/example-tool.js). Tool names appear in the UI
sidebar under **Custom tools** and are usable by the agent immediately.

Remember to **mount the directory** in Docker (`-v "$PWD/tools:/app/tools:ro"`),
since custom modules are not part of the image.

---

## Project layout

```
public/
  agent.html  # the browser UI (chat + streaming + info sidebar + task runner)
src/
  config.ts   # schema (zod) + file/env loading (model, tools, mcp, tasks, …)
  mcp.ts      # MultiServerMCPClient → tools
  tools.ts    # dynamic custom-tool loading
  agent.ts    # createDeepAgent wiring (model + tools + subagents + sandbox)
  runner.ts   # task template rendering + run registry + async/webhook
  server.ts   # Express HTTP API + UI routes (/agent, /agent/info, /agent/stream, …)
  index.ts    # entrypoint + graceful shutdown
```
