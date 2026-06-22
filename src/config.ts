import { readFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const StdioServer = z.object({
  transport: z.literal("stdio").optional(),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  cwd: z.string().optional(),
});

const RemoteServer = z.object({
  transport: z.enum(["http", "sse"]).optional(),
  url: z.string().url(),
  headers: z.record(z.string()).optional(),
});

export const McpServerSchema = z.union([StdioServer, RemoteServer]);

export const TaskSchema = z.object({
  description: z.string().optional(),
  prompt: z.string(),
  // JSON Schema object; when present the task returns a structured `verdict`.
  responseSchema: z.record(z.any()).optional(),
});

export const SubagentSchema = z.object({
  name: z.string(),
  description: z.string(),
  prompt: z.string().optional(),
  systemPrompt: z.string().optional(),
  // Tool names (MCP or custom) this subagent may use; omit for all.
  tools: z.array(z.string()).optional(),
  model: z.string().optional(),
});

const SandboxOptions = z.object({
  enabled: z.boolean().default(true),
  rootDir: z.string().optional(),
  timeout: z.number().optional(),
  maxOutputBytes: z.number().optional(),
  inheritEnv: z.boolean().default(true),
  env: z.record(z.string()).optional(),
});

export const SandboxSchema = z
  .union([z.boolean(), SandboxOptions])
  .default(false)
  .transform((v) => (typeof v === "boolean" ? { enabled: v, inheritEnv: true } : { ...v }));

export const BuiltinsSchema = z
  .object({
    planning: z.boolean().default(true),
    filesystem: z.boolean().default(true),
  })
  .default({ planning: true, filesystem: true });

export const ConfigSchema = z.object({
  model: z.string().default("google:gemini-3.5-flash"),
  modelSettings: z.record(z.any()).optional(),
  systemPrompt: z.string().default("You are a helpful assistant."),
  maxSteps: z.coerce.number().default(50),
  builtins: BuiltinsSchema,
  sandbox: SandboxSchema,
  mcpServers: z.record(McpServerSchema).default({}),
  tools: z.array(z.string()).default([]),
  subagents: z.array(SubagentSchema).default([]),
  tasks: z.record(TaskSchema).default({}),
  host: z.string().default("0.0.0.0"),
  port: z.coerce.number().default(8080),
});

export type AgentConfig = z.infer<typeof ConfigSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;
export type Subagent = z.infer<typeof SubagentSchema>;
export type Task = z.infer<typeof TaskSchema>;
export type Sandbox = z.infer<typeof SandboxSchema>;

async function maybeFromFile(value: string | undefined): Promise<string | undefined> {
  if (!value) return undefined;
  // Only treat the value as a file path when it points at an actual file; a
  // value that happens to match a directory name is used as a literal prompt.
  if (existsSync(value) && statSync(value).isFile()) return (await readFile(value, "utf8")).trim();
  return value;
}

export async function loadConfig(): Promise<AgentConfig> {
  const configPath = process.env.CONFIG_PATH || "config.json";
  let fileConfig: unknown = {};
  let baseDir = process.cwd();

  if (existsSync(configPath)) {
    fileConfig = JSON.parse(await readFile(configPath, "utf8"));
    baseDir = path.dirname(path.resolve(configPath));
    console.log(`[config] loaded ${path.resolve(configPath)}`);
  } else if (process.env.CONFIG_PATH) {
    throw new Error(`CONFIG_PATH set to "${configPath}" but no file found there`);
  } else {
    console.log("[config] no config.json found; using env + defaults");
  }

  const parsed = ConfigSchema.parse(fileConfig);

  if (process.env.MODEL) parsed.model = process.env.MODEL;
  const sysPrompt = await maybeFromFile(process.env.SYSTEM_PROMPT);
  if (sysPrompt) parsed.systemPrompt = sysPrompt;
  if (process.env.HOST) parsed.host = process.env.HOST;
  if (process.env.PORT) parsed.port = Number(process.env.PORT);
  if (process.env.SANDBOX != null) {
    parsed.sandbox = { ...parsed.sandbox, enabled: /^(1|true|yes|on)$/i.test(process.env.SANDBOX) };
  }
  if (process.env.MCP_SERVERS) {
    const envServers = z.record(McpServerSchema).parse(JSON.parse(process.env.MCP_SERVERS));
    parsed.mcpServers = { ...parsed.mcpServers, ...envServers };
  }

  parsed.tools = parsed.tools.map((p) => (path.isAbsolute(p) ? p : path.resolve(baseDir, p)));
  return parsed;
}
