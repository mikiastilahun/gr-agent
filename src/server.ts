import path from "node:path";
import express from "express";
import type { BuiltAgent } from "./agent.js";
import type { AgentConfig } from "./config.js";
import { RunRegistry, executeRun, postCallback } from "./runner.js";
import { resolveContext, contextInfo, ContextValidationError } from "./context.js";

// Static UI assets live in ./public at the project root (cwd), shipped alongside
// the compiled dist/ in the image.
const PUBLIC_DIR = path.join(process.cwd(), "public");

/**
 * Expose the compiled agent over HTTP. Intended for a closed cluster (no auth).
 *
 *   GET  /health        -> liveness + loaded model/tools/tasks
 *   GET  /agent          -> minimal browser UI to prompt the agent
 *   GET  /agent/info      -> sanitized snapshot (model, mcp, tools, tasks) for the UI
 *   POST /agent/stream    -> UI-friendly stream: tagged token/tool NDJSON events
 *   POST /run/:task      -> trigger a named task (the main entrypoint)
 *   GET  /runs/:id       -> poll an async run
 *   POST /invoke         -> run the agent with raw messages/input
 *   POST /stream         -> stream raw agent updates as NDJSON
 *
 * Triggering a task — POST /run/verify-application
 *   body: { "applicationId": "abc123" }            // fills the task template
 *   Runs synchronously and returns the result by default.
 *
 *   For fire-and-forget, add async/callback:
 *   body: { "applicationId": "abc123", "async": true, "callbackUrl": "http://..." }
 *   Returns 202 + { runId } immediately; result is POSTed to callbackUrl when
 *   done and is also retrievable at GET /runs/:runId.
 */
export async function startServer(built: BuiltAgent, config: AgentConfig): Promise<void> {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const runs = new RunRegistry();

  // Resolve merged context for a request; on validation failure, send 400 and
  // return null so the caller bails before invoking the model.
  const resolveOr400 = (
    reqContext: unknown,
    res: express.Response,
  ): Record<string, unknown> | null => {
    try {
      return resolveContext(config, reqContext as Record<string, unknown> | undefined);
    } catch (err) {
      if (err instanceof ContextValidationError) {
        res.status(400).json({ error: err.message });
        return null;
      }
      throw err;
    }
  };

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

  // Minimal browser UI for prompting the agent and watching it stream.
  app.get("/agent", (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "agent.html"));
  });

  // Sanitized view of what's loaded (model, MCP servers, tools, subagents,
  // tasks, sandbox) for the UI. Secrets (MCP auth headers, server/sandbox env)
  // are deliberately omitted.
  app.get("/agent/info", (_req, res) => {
    res.json(buildInfo(built, config));
  });

  // Stream a single freeform prompt as clean, tagged NDJSON events the UI can
  // render directly (token text + tool activity), so the browser never has to
  // parse raw LangGraph chunk shapes.
  app.post("/agent/stream", async (req, res) => {
    let input: { messages: { role: string; content: string }[] };
    try {
      input = toAgentInput(req.body);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    const context = resolveOr400((req.body as Record<string, unknown>)?.context, res);
    if (context === null) return;
    res.setHeader("Content-Type", "application/x-ndjson");
    const emit = (evt: Record<string, unknown>) => res.write(JSON.stringify(evt) + "\n");

    try {
      // messages mode -> token-level text; updates mode -> tool calls/results.
      const stream = await built.agent.stream(input, { streamMode: ["messages", "updates"], context });
      for await (const part of stream) {
        // With multiple stream modes LangGraph yields [mode, data] tuples.
        const [mode, data] = Array.isArray(part) ? part : ["updates", part];
        if (mode === "messages") emitMessageTokens(data, emit);
        else emitToolActivity(data, emit);
      }
      emit({ type: "done" });
      res.end();
    } catch (err) {
      emit({ type: "error", message: (err as Error).message });
      res.end();
    }
  });

  // Trigger a named task with a payload of template variables.
  app.post("/run/:task", async (req, res) => {
    const taskName = req.params.task;
    const task = config.tasks[taskName];
    if (!task) {
      res.status(404).json({ error: `Unknown task "${taskName}"`, tasks: Object.keys(config.tasks) });
      return;
    }

    // Separate control flags and context from template variables.
    const { async: isAsync, callbackUrl, context: reqContext, ...vars } =
      (req.body ?? {}) as Record<string, unknown>;
    const context = resolveOr400(reqContext, res);
    if (context === null) return;
    const record = runs.create(taskName, vars);
    // Tasks with a responseSchema have their own structured-output agent.
    const agent = built.taskAgents.get(taskName) ?? built.agent;

    if (isAsync || callbackUrl) {
      // Fire-and-forget: respond now, finish in the background.
      res.status(202).json({ runId: record.runId, status: record.status });
      void executeRun(agent, task, record, context).then((done) => {
        console.log(`[run] ${done.runId} (${taskName}) -> ${done.status}`);
        if (typeof callbackUrl === "string") void postCallback(callbackUrl, done);
      });
      return;
    }

    const done = await executeRun(agent, task, record, context);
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
      const input = toAgentInput(req.body);
      const context = resolveOr400((req.body as Record<string, unknown>)?.context, res);
      if (context === null) return;
      const result = await built.agent.invoke(input, { context });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post("/stream", async (req, res) => {
    try {
      const input = toAgentInput(req.body);
      const context = resolveOr400((req.body as Record<string, unknown>)?.context, res);
      if (context === null) return;
      res.setHeader("Content-Type", "application/x-ndjson");
      const stream = await built.agent.stream(input, { streamMode: "updates", context });
      for await (const chunk of stream) {
        res.write(JSON.stringify(chunk) + "\n");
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

/**
 * A sanitized snapshot of the running agent for the UI. Tools are grouped by the
 * MCP server that produced them (names are "server__tool"); anything unprefixed
 * is a custom-module tool. MCP auth headers and env are intentionally excluded.
 */
function buildInfo(built: BuiltAgent, config: AgentConfig) {
  const serverNames = Object.keys(config.mcpServers);
  const mcpServers = serverNames.map((name) => {
    const s = config.mcpServers[name] as {
      transport?: string;
      url?: string;
      command?: string;
      args?: string[];
    };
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
    modelOptions: config.modelOptions ?? null,
    systemPrompt: config.systemPrompt,
    context: contextInfo(config),
    sandbox: { enabled: config.sandbox.enabled, rootDir: config.sandbox.rootDir ?? null },
    toolCount: built.toolNames.length,
    mcpServers,
    customTools,
    subagents: config.subagents.map((s) => ({
      name: s.name,
      description: s.description,
      tools: s.tools ?? null,
    })),
    tasks: Object.entries(config.tasks).map(([name, t]) => ({
      name,
      description: t.description ?? null,
      // Template variables the trigger payload must supply, e.g. {{text}}.
      variables: templateVars(t.prompt),
      // Tasks with a responseSchema return a structured `verdict`.
      structured: t.responseSchema != null,
    })),
  };
}

/** Extract distinct {{placeholder}} names from a prompt template. */
function templateVars(template: string): string[] {
  const vars = new Set<string>();
  for (const m of template.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) vars.add(m[1]);
  return [...vars];
}

type Emit = (evt: Record<string, unknown>) => void;

/** Pull plain text out of a message content (string, or array of content blocks). */
function contentToString(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string"
        ? (b as { text: string }).text
        : ""))
      .join("");
  }
  return "";
}

/** messages mode yields [messageChunk, metadata]; emit AI text deltas as tokens. */
function emitMessageTokens(data: unknown, emit: Emit): void {
  const chunk = Array.isArray(data) ? data[0] : data;
  if (!chunk || typeof chunk !== "object") return;
  const msg = chunk as { getType?: () => string; content?: unknown };
  // Only stream assistant text — skip tool/human chunks.
  if (typeof msg.getType === "function" && msg.getType() !== "ai") return;
  const text = contentToString(msg.content);
  if (text) emit({ type: "token", text });
}

/** updates mode yields { node: { messages: [...] } }; surface tool calls/results. */
function emitToolActivity(data: unknown, emit: Emit): void {
  if (!data || typeof data !== "object") return;
  for (const value of Object.values(data as Record<string, unknown>)) {
    const messages = (value as { messages?: unknown })?.messages;
    if (!Array.isArray(messages)) continue;
    for (const m of messages) {
      const msg = m as {
        getType?: () => string;
        tool_calls?: { name: string; args: unknown }[];
        name?: string;
        content?: unknown;
      };
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        for (const call of msg.tool_calls) emit({ type: "tool", name: call.name, args: call.args });
      } else if (typeof msg.getType === "function" && msg.getType() === "tool") {
        emit({ type: "tool_result", name: msg.name ?? "tool", content: contentToString(msg.content) });
      }
    }
  }
}

/** Accept either a full LangGraph message list or a plain input string. */
function toAgentInput(body: unknown): { messages: { role: string; content: string }[] } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (Array.isArray(b.messages)) {
    return { messages: b.messages as { role: string; content: string }[] };
  }
  if (typeof b.input === "string") {
    return { messages: [{ role: "user", content: b.input }] };
  }
  throw new Error('Request body must include "messages" (array) or "input" (string)');
}
