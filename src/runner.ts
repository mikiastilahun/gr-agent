import { randomUUID } from "node:crypto";
import type { AgentLike } from "./agent.js";
import type { Task } from "./config.js";

export type RunStatus = "running" | "completed" | "failed";

export interface RunRecord {
  runId: string;
  task: string;
  status: RunStatus;
  input: Record<string, unknown>;
  startedAt: string;
  finishedAt?: string;
  // Final assistant text — the agent's natural-language conclusion.
  output?: string;
  // Structured result when the task declares a responseSchema (else undefined).
  verdict?: unknown;
  // Full LangGraph end state (messages, etc.) for callers that want detail.
  result?: unknown;
  error?: string;
}

/**
 * In-memory registry of runs. The agent is expected to run inside a closed
 * cluster as a single instance; this gives trigger callers a runId to poll
 * (`GET /runs/:id`) without an external datastore. Old completed runs are
 * trimmed so the map can't grow unbounded.
 */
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
    // Drop oldest finished runs first.
    const finished = [...this.runs.values()]
      .filter((r) => r.status !== "running")
      .sort((a, b) => (a.finishedAt ?? "").localeCompare(b.finishedAt ?? ""));
    for (const r of finished) {
      if (this.runs.size <= this.maxRuns) break;
      this.runs.delete(r.runId);
    }
  }
}

/**
 * Fill a task prompt template's {{placeholders}} from the trigger payload.
 * Throws if the template references a variable that wasn't provided, so a
 * trigger never silently sends a literal "{{applicationId}}" to the model.
 */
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

/** Run a task to completion against the agent, mutating the run record. */
export async function executeRun(
  agent: AgentLike,
  task: Task,
  record: RunRecord,
  context?: Record<string, unknown>,
): Promise<RunRecord> {
  try {
    const content = renderTemplate(task.prompt, record.input);
    const input = { messages: [{ role: "user", content }] };
    const result = context
      ? await agent.invoke(input, { context })
      : await agent.invoke(input);
    record.result = result;
    record.output = extractFinalText(result);
    // When a responseSchema is set, deepagents puts the parsed object here.
    record.verdict = (result as { structuredResponse?: unknown })?.structuredResponse;
    record.status = "completed";
  } catch (err) {
    record.status = "failed";
    record.error = (err as Error).message;
  } finally {
    record.finishedAt = new Date().toISOString();
  }
  return record;
}

/** POST a finished run record to a callback URL (best-effort). */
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

/** Pull the last assistant message's text out of a LangGraph end state. */
function extractFinalText(result: unknown): string {
  const messages = (result as { messages?: unknown[] })?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return "";
  const last = messages[messages.length - 1] as { content?: unknown };
  return contentToText(last?.content);
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block) =>
        typeof block === "string"
          ? block
          : typeof (block as { text?: unknown })?.text === "string"
            ? (block as { text: string }).text
            : "",
      )
      .join("");
  }
  return "";
}
