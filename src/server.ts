import express from "express";
import type { BuiltAgent } from "./agent.js";
import type { AgentConfig } from "./config.js";
import { RunRegistry, executeRun, postCallback } from "./runner.js";

/**
 * Expose the compiled agent over HTTP. Intended for a closed cluster (no auth).
 *
 *   GET  /health        -> liveness + loaded model/tools/tasks
 *   POST /run/:task      -> trigger a named task (the main entrypoint)
 *   GET  /runs/:id       -> poll an async run
 *   POST /invoke         -> run the agent with raw messages/input
 *   POST /stream         -> stream agent updates as NDJSON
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

  // Trigger a named task with a payload of template variables.
  app.post("/run/:task", async (req, res) => {
    const taskName = req.params.task;
    const task = config.tasks[taskName];
    if (!task) {
      res.status(404).json({ error: `Unknown task "${taskName}"`, tasks: Object.keys(config.tasks) });
      return;
    }

    // Separate control flags from template variables.
    const { async: isAsync, callbackUrl, ...vars } = (req.body ?? {}) as Record<string, unknown>;
    const record = runs.create(taskName, vars);
    // Tasks with a responseSchema have their own structured-output agent.
    const agent = built.taskAgents.get(taskName) ?? built.agent;

    if (isAsync || callbackUrl) {
      // Fire-and-forget: respond now, finish in the background.
      res.status(202).json({ runId: record.runId, status: record.status });
      void executeRun(agent, task, record).then((done) => {
        console.log(`[run] ${done.runId} (${taskName}) -> ${done.status}`);
        if (typeof callbackUrl === "string") void postCallback(callbackUrl, done);
      });
      return;
    }

    const done = await executeRun(agent, task, record);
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
      const result = await built.agent.invoke(input);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post("/stream", async (req, res) => {
    try {
      const input = toAgentInput(req.body);
      res.setHeader("Content-Type", "application/x-ndjson");
      const stream = await built.agent.stream(input, { streamMode: "updates" });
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
