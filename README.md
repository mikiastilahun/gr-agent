# gr-agent

A generic, deployment-configurable agent built on [LangGraph DeepAgents](https://docs.langchain.com/oss/javascript/deepagents/overview).

One image, many agents. Everything that makes an agent specific — its **model
provider**, **system prompt**, **MCP servers**, **custom tools**, and
**subagents** — is supplied as configuration at deploy time. Nothing is baked in.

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
                                                   HTTP server (/invoke /stream /health)
```

## Configuration

Configuration comes from a JSON file (`CONFIG_PATH`, default `./config.json`)
with environment-variable overrides on top. See
[`config.example.json`](./config.example.json) and [`.env.example`](./.env.example).

| Field | Description |
|-------|-------------|
| `model` | `provider:model` string. Defaults to `google-genai:gemini-3.5-flash`. Others: `anthropic:claude-sonnet-4-6`, `openai:gpt-4o`. |
| `modelOptions` | Optional params (`temperature`, `maxTokens`, …) passed via `initChatModel`. |
| `systemPrompt` | The agent's system instructions. |
| `mcpServers` | Map of name → MCP server config (`stdio` subprocess or `http`/`sse` endpoint). Their tools are auto-loaded. |
| `tools` | Paths to local JS/TS modules exporting LangChain tools (resolved relative to the config file). |
| `subagents` | Named specialist agents the main agent can delegate to; each can be scoped to a subset of tools. |
| `tasks` | Named, triggerable jobs (prompt template + optional `responseSchema`). See [Triggering tasks](#triggering-tasks). |
| `sandbox` | `true` (or an options object) to give the agent shell + filesystem access to its container. See [Sandbox](#sandbox). |
| `host` / `port` | HTTP bind address (defaults `0.0.0.0:8080`). |

### Environment overrides

These win over the config file, so the same config can be re-pointed per deploy:

- `MODEL` — overrides `model` (set the model provider and name at run time).
- `SYSTEM_PROMPT` — inline string **or** a path to a file containing the prompt.
- `MCP_SERVERS` — a JSON object merged over `mcpServers`.
- `HOST`, `PORT`, `CONFIG_PATH`.
- Provider keys: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, …

## Run locally

```bash
npm install
cp config.example.json config.json   # edit for your deployment
cp .env.example .env                  # add your provider API key
npm run dev                           # or: npm run build && npm run serve
```

## Run with Docker

The config file (and any tool modules it references) is mounted at deploy time —
the image stays generic.

```bash
# Defaults to Gemini; just supply the matching key:
GOOGLE_API_KEY=... docker compose up --build

# Or pick a different model/provider at run time:
MODEL=anthropic:claude-sonnet-4-6 ANTHROPIC_API_KEY=sk-... docker compose up --build
```

Or with plain Docker:

```bash
docker build -t gr-agent .
docker run -p 8080:8080 \
  -e MODEL=openai:gpt-4o \
  -e OPENAI_API_KEY=sk-... \
  -v "$PWD/config.json:/app/config.json:ro" \
  gr-agent
```

## Triggering tasks

The agent is built to run **independently to complete a job**, triggered over
HTTP by an id (no auth — meant for a closed cluster). You define **named tasks**
in config; each is a prompt template whose `{{placeholders}}` are filled from the
trigger payload.

```jsonc
// config.json
"tasks": {
  "verify-application": {
    "description": "Verify a cashback application.",
    "prompt": "Verify cashback application {{applicationId}}. ..."
  }
}
```

Trigger it:

```bash
# Synchronous: runs to completion, returns the run record (status + output).
curl -X POST localhost:8080/run/verify-application \
  -H 'content-type: application/json' \
  -d '{"applicationId": "abc123"}'

# Fire-and-forget: returns 202 + { runId } immediately. Result is POSTed to
# callbackUrl when done, and is also retrievable at GET /runs/:runId.
curl -X POST localhost:8080/run/verify-application \
  -H 'content-type: application/json' \
  -d '{"applicationId": "abc123", "async": true, "callbackUrl": "http://orchestrator/done"}'

# Poll an async run
curl localhost:8080/runs/<runId>
```

A run record looks like:

```json
{ "runId": "…", "task": "verify-application", "status": "completed",
  "input": { "applicationId": "abc123" },
  "output": "Application abc123 verified: fields match the receipt.",
  "verdict": { "applicationId": "abc123", "verified": true, "statusUpdated": true, "issues": [], "summary": "…" },
  "result": { "messages": [ … ] } }
```

`output` is the agent's final text; `verdict` is the structured result (present
only when the task declares a `responseSchema`, see below); `result` is the full
LangGraph end state. Any body key other than `async`/`callbackUrl` becomes a
template variable.

### Structured verdicts

Add a `responseSchema` (a JSON Schema object) to a task and the agent is forced
to return a value matching it — surfaced as `verdict` on the run record. Use this
when an orchestrator needs a machine-readable result rather than prose:

```jsonc
"verify-application": {
  "prompt": "Verify cashback application {{applicationId}}. …",
  "responseSchema": {
    "type": "object",
    "properties": {
      "verified":      { "type": "boolean" },
      "statusUpdated": { "type": "boolean" },
      "issues":        { "type": "array", "items": { "type": "string" } },
      "summary":       { "type": "string" }
    },
    "required": ["verified", "statusUpdated", "issues", "summary"]
  }
}
```

Tasks without a `responseSchema` just return free-text `output`.

### Example: cashback verification

[`config.cashback.example.json`](./config.cashback.example.json) +
[`tools/cashback.js`](./tools/cashback.js) implement the verification use case
end to end: triggered with an application id, the agent calls `get_application`
and `get_document`, checks the submitted fields against the uploaded documents,
and calls `update_application_status` to set `"verified"` only when everything is
correct (otherwise it leaves the status and explains the problems).

```bash
cp config.cashback.example.json config.json
# point the tools at your API:
export CASHBACK_API_URL=https://cashback.internal/api CASHBACK_API_TOKEN=…
export GOOGLE_API_KEY=…
npm run dev
curl -X POST localhost:8080/run/verify-application -d '{"applicationId":"abc123"}' -H 'content-type: application/json'
```

Adjust the request paths/payloads in `tools/cashback.js` to match your real API.

## Other API endpoints

```bash
# Liveness + what's loaded (model, tools, subagents, tasks)
curl localhost:8080/health

# Raw run with arbitrary messages (no task template)
curl -X POST localhost:8080/invoke \
  -H 'content-type: application/json' \
  -d '{"input": "What is the weather in Tokyo?"}'

# Stream updates (NDJSON)
curl -N -X POST localhost:8080/stream \
  -H 'content-type: application/json' \
  -d '{"messages":[{"role":"user","content":"Research LangGraph deep agents."}]}'
```

`/invoke` and `/stream` accept either a full `messages` array or the shorthand
`{"input": "..."}`.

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

When enabled, the agent gains the built-in `execute` (shell) tool plus filesystem
tools (`ls`, `read`, `write`, `edit`, `glob`, `grep`) operating on `rootDir`.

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

## Custom tools

Drop a module next to your config and reference it from `tools`. The loader
accepts a default export, a `tools` array export, or named tool exports — see
[`tools/example-tool.js`](./tools/example-tool.js).

## Project layout

```
src/
  config.ts   # schema (zod) + file/env loading (model, tools, mcp, tasks, …)
  mcp.ts      # MultiServerMCPClient → tools
  tools.ts    # dynamic custom-tool loading
  agent.ts    # createDeepAgent wiring (model + tools + subagents + sandbox)
  runner.ts   # task template rendering + run registry + async/webhook
  server.ts   # Express HTTP API (/run/:task, /runs/:id, /invoke, /stream)
  index.ts    # entrypoint + graceful shutdown
```
