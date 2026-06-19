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
      res.end(JSON.stringify({ error: (err as Error).message }) + "\n");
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
