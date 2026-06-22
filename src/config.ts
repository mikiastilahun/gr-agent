import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

/**
 * Configuration schema for a gr-agent deployment.
 *
 * Everything an agent needs — model, system prompt, MCP servers, custom tools
 * and subagents — is described here as data so a single image can be specialized
 * at deploy time by mounting a config file and/or setting environment variables.
 */

// A single MCP server. Mirrors @langchain/mcp-adapters' MultiServerMCPClient
// server config. `stdio` launches a local subprocess; `http`/`sse` connect to a
// remote endpoint.
const StdioServer = z.object({
  transport: z.literal("stdio").optional(),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  cwd: z.string().optional(),
});

const HttpServer = z.object({
  transport: z.enum(["http", "sse"]).optional(),
  url: z.string().url(),
  headers: z.record(z.string()).optional(),
});

export const McpServerSchema = z.union([StdioServer, HttpServer]);

// A named, triggerable task. `prompt` is a template whose {{placeholders}} are
// filled from the trigger payload (e.g. {{applicationId}}). This is how a
// generic agent is pointed at a specific job: trigger POST /run/<name> with the
// variables the template needs.
export const TaskSchema = z.object({
  description: z.string().optional(),
  prompt: z.string(),
  // Optional JSON Schema (an object with "type":"object", "properties", …).
  // When present, the agent is forced to return a structured value matching it,
  // surfaced as `verdict` on the run record. Use this when an orchestrator needs
  // a machine-readable result, not just prose.
  responseSchema: z.record(z.any()).optional(),
});

export const SubagentSchema = z.object({
  name: z.string(),
  description: z.string(),
  // deepagents uses `prompt` for a subagent's instructions; we accept either.
  prompt: z.string().optional(),
  systemPrompt: z.string().optional(),
  // Names of loaded tools (from MCP or custom modules) this subagent may use.
  // Omit to give the subagent access to the full tool set.
  tools: z.array(z.string()).optional(),
  model: z.string().optional(),
});

// Sandbox: give the agent shell + filesystem tools that operate on the
// container it runs in (deepagents' LocalShellBackend). The Docker container is
// the isolation boundary, so the agent can install packages, run scripts, read
// and write files, etc. to achieve its goal. `true` enables it with defaults.
const SandboxOptions = z.object({
  enabled: z.boolean().default(true),
  // Working dir for shell + filesystem. Defaults to SANDBOX_ROOT env or cwd.
  rootDir: z.string().optional(),
  timeout: z.number().optional(),
  maxOutputBytes: z.number().optional(),
  // Inherit the process env (incl. PATH) into the agent's shell. Needed for most
  // commands to work; note it also exposes this process's env (e.g. API keys) to
  // shell commands the agent runs.
  inheritEnv: z.boolean().default(true),
  env: z.record(z.string()).optional(),
  virtualMode: z.boolean().optional(),
});

export const SandboxSchema = z
  .union([z.boolean(), SandboxOptions])
  .default(false)
  .transform((v) =>
    typeof v === "boolean" ? { enabled: v, inheritEnv: true } : { ...v },
  );

export type Sandbox = z.infer<typeof SandboxSchema>;

export const ConfigSchema = z.object({
  // "provider:model" string, e.g. "google-genai:gemini-3.5-flash".
  model: z.string().default("google-genai:gemini-3.5-flash"),
  // Passed to initChatModel when present (temperature, maxTokens, etc.).
  modelOptions: z.record(z.any()).optional(),
  systemPrompt: z.string().default("You are a helpful assistant."),
  // Map of server name -> server config.
  mcpServers: z.record(McpServerSchema).default({}),
  // Paths (absolute or relative to the config file) to JS/TS modules that
  // export LangChain tools. See src/tools.ts for the expected export shape.
  tools: z.array(z.string()).default([]),
  subagents: z.array(SubagentSchema).default([]),
  // Named tasks the agent can be triggered to perform, keyed by task name.
  tasks: z.record(TaskSchema).default({}),
  // Static runtime context (key/value) folded into the agent's system prompt and
  // exposed to tools via runtime.context. Per-request context is merged over this
  // (request wins). See src/context.ts.
  context: z.record(z.any()).default({}),
  // Optional JSON Schema (object with "type":"object","properties",…) used to
  // validate the merged context. Enforced subset: required, per-property type,
  // and enum. Absent = no validation.
  contextSchema: z.record(z.any()).optional(),
  // Optional template controlling how context renders into the system prompt.
  // {{key}} placeholders are filled from the merged context (missing => empty).
  // Absent = an auto-generated "## Context" block listing all keys.
  contextTemplate: z.string().optional(),
  // Shell + filesystem access to the container. `true`, or an options object.
  sandbox: SandboxSchema,
  // Bind address for the HTTP server.
  host: z.string().default("0.0.0.0"),
  port: z.coerce.number().default(8080),
});

export type AgentConfig = z.infer<typeof ConfigSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;
export type Subagent = z.infer<typeof SubagentSchema>;
export type Task = z.infer<typeof TaskSchema>;

/** Read a value from a file path if it points to one, otherwise return as-is. */
async function maybeFromFile(value: string | undefined): Promise<string | undefined> {
  if (!value) return undefined;
  if (existsSync(value)) return (await readFile(value, "utf8")).trim();
  return value;
}

/**
 * Load configuration from (in increasing priority):
 *   1. The JSON file at CONFIG_PATH (default ./config.json if present).
 *   2. Environment variable overrides.
 *
 * Relative tool paths are resolved against the config file's directory so a
 * mounted config can ship its own tool modules alongside it.
 */
export async function loadConfig(): Promise<AgentConfig> {
  const configPath = process.env.CONFIG_PATH || "config.json";
  let fileConfig: unknown = {};
  let baseDir = process.cwd();

  if (existsSync(configPath)) {
    const raw = await readFile(configPath, "utf8");
    fileConfig = JSON.parse(raw);
    baseDir = path.dirname(path.resolve(configPath));
    console.log(`[config] loaded ${path.resolve(configPath)}`);
  } else if (process.env.CONFIG_PATH) {
    throw new Error(`CONFIG_PATH set to "${configPath}" but no file found there`);
  } else {
    console.log("[config] no config.json found; using env + defaults");
  }

  const parsed = ConfigSchema.parse(fileConfig);

  // Environment overrides. These win over the file so the same config can be
  // re-pointed at a different model/provider per deployment.
  if (process.env.MODEL) parsed.model = process.env.MODEL;
  const sysPrompt = await maybeFromFile(process.env.SYSTEM_PROMPT);
  if (sysPrompt) parsed.systemPrompt = sysPrompt;
  if (process.env.HOST) parsed.host = process.env.HOST;
  if (process.env.PORT) parsed.port = Number(process.env.PORT);

  // Toggle the sandbox via env (SANDBOX=true/false) without touching the file.
  if (process.env.SANDBOX != null) {
    parsed.sandbox = { ...parsed.sandbox, enabled: /^(1|true|yes|on)$/i.test(process.env.SANDBOX) };
  }

  // MCP servers can also be supplied entirely via env as JSON, merged on top.
  if (process.env.MCP_SERVERS) {
    const envServers = z.record(McpServerSchema).parse(JSON.parse(process.env.MCP_SERVERS));
    parsed.mcpServers = { ...parsed.mcpServers, ...envServers };
  }

  // Static context can also be supplied via env as JSON (CONTEXT), merged on top
  // of the file's context, e.g. CONTEXT='{"environment":"staging"}'.
  if (process.env.CONTEXT) {
    const envContext = z.record(z.any()).parse(JSON.parse(process.env.CONTEXT));
    parsed.context = { ...parsed.context, ...envContext };
  }

  // Resolve relative tool module paths against the config directory.
  parsed.tools = parsed.tools.map((p) => (path.isAbsolute(p) ? p : path.resolve(baseDir, p)));

  return parsed;
}
