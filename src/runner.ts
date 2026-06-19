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
