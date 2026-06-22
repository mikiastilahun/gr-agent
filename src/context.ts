import { z } from "zod";
import { dynamicSystemPromptMiddleware } from "langchain";
import type { AgentConfig } from "./config.js";

/** Thrown when a merged context fails validation against config.contextSchema. */
export class ContextValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContextValidationError";
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Deep-merge dynamic request context over static config context (request wins). */
export function mergeContext(
  staticCtx: Record<string, unknown> | undefined,
  requestCtx: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(staticCtx ?? {}) };
  for (const [k, v] of Object.entries(requestCtx ?? {})) {
    const prev = out[k];
    out[k] = isPlainObject(prev) && isPlainObject(v) ? mergeContext(prev, v) : v;
  }
  return out;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number";
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "array": return Array.isArray(value);
    case "object": return isPlainObject(value);
    default: return true; // unsupported keyword: skip
  }
}

/**
 * Validate `context` against a JSON Schema subset: top-level `required`,
 * per-property `type`, and `enum`. Undeclared keys are allowed; unsupported
 * keywords are ignored. Throws ContextValidationError on the first violation.
 */
export function validateContext(
  context: Record<string, unknown>,
  schema: Record<string, any> | undefined,
): void {
  if (!schema) return;
  const required: string[] = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) {
    if (!(key in context) || context[key] == null) {
      throw new ContextValidationError(`Missing required context field "${key}"`);
    }
  }
  const props: Record<string, any> = isPlainObject(schema.properties) ? schema.properties : {};
  for (const [key, spec] of Object.entries(props)) {
    if (!(key in context) || context[key] == null) continue;
    const value = context[key];
    if (typeof spec?.type === "string" && !matchesType(value, spec.type)) {
      throw new ContextValidationError(`Context field "${key}" must be of type ${spec.type}`);
    }
    if (Array.isArray(spec?.enum) && !spec.enum.includes(value)) {
      throw new ContextValidationError(
        `Context field "${key}" must be one of: ${spec.enum.join(", ")}`,
      );
    }
  }
}

/** Merge static + request context and validate. The server's per-request entry point. */
export function resolveContext(
  config: Pick<AgentConfig, "context" | "contextSchema">,
  requestCtx: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const merged = mergeContext(config.context, requestCtx);
  validateContext(merged, config.contextSchema);
  return merged;
}

function formatValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Lenient {{key}} substitution against context; missing keys render empty. */
function renderTemplateLenient(template: string, context: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, key: string) =>
    key in context && context[key] != null ? formatValue(context[key]) : "",
  );
}

/**
 * Render merged context into a system-prompt fragment. With a template, fill its
 * {{key}} placeholders (missing => empty). Without one, emit an auto "## Context"
 * block listing every key, or "" when context is empty.
 */
export function renderContextBlock(
  context: Record<string, unknown>,
  template: string | undefined,
): string {
  if (template) return `\n\n${renderTemplateLenient(template, context)}`;
  const keys = Object.keys(context);
  if (keys.length === 0) return "";
  const lines = keys.map((k) => `- ${k}: ${formatValue(context[k])}`);
  return `\n\n## Context\n${lines.join("\n")}`;
}

/** Sanitized view of declared context for /agent/info — values omitted. */
export function contextInfo(config: Pick<AgentConfig, "context" | "contextSchema">) {
  const props: Record<string, any> = isPlainObject(config.contextSchema?.properties)
    ? (config.contextSchema!.properties as Record<string, any>)
    : {};
  const ctx = config.context ?? {};
  const keys = [...new Set([...Object.keys(ctx), ...Object.keys(props)])];
  return {
    hasSchema: config.contextSchema != null,
    keys: keys.map((name) => ({
      name,
      type: typeof props[name]?.type === "string" ? (props[name].type as string) : null,
      hasStaticDefault: name in ctx,
    })),
  };
}

/** Permissive schema handed to createDeepAgent so runtime.context is populated. */
export const passthroughContextSchema = z.object({}).passthrough();

/**
 * dynamicSystemPromptMiddleware that APPENDS the rendered context block to the
 * system message (it concatenates, preserving deepagents' base prompt and the
 * configured systemPrompt). The merged context arrives as runtime.context,
 * resolved per request by the server via resolveContext().
 */
export function buildContextMiddleware(config: Pick<AgentConfig, "contextTemplate">) {
  return dynamicSystemPromptMiddleware<Record<string, unknown>>((_state, runtime) =>
    renderContextBlock(runtime.context ?? {}, config.contextTemplate),
  );
}
