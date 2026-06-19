import { exec } from "node:child_process";
import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import path from "node:path";
import { tool } from "ai";
import { z } from "zod";
import type { ToolSet } from "../tools.js";
import type { Sandbox } from "../config.js";

function rootOf(sandbox: Sandbox): string {
  return sandbox.rootDir ?? process.env.SANDBOX_ROOT ?? process.cwd();
}

/**
 * Resolve a user-supplied path against root and reject escapes. The check is
 * lexical: it blocks `..` traversal and absolute paths, but does not resolve
 * symlinks inside root that point outside it. This matches the threat model —
 * the container is the isolation boundary, and when the sandbox is enabled
 * `execute_bash` already grants unrestricted shell access to that container.
 */
function resolveInRoot(root: string, p: string): string {
  const abs = path.resolve(root, p);
  const rel = path.relative(root, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`path "${p}" is outside the sandbox root`);
  }
  return abs;
}

export function sandboxTools(sandbox: Sandbox): ToolSet {
  const root = rootOf(sandbox);
  const env = sandbox.inheritEnv ? { ...process.env, ...(sandbox.env ?? {}) } : { ...(sandbox.env ?? {}) };
  const timeout = sandbox.timeout ?? 120_000;
  const maxBuffer = sandbox.maxOutputBytes ?? 10 * 1024 * 1024;

  return {
    execute_bash: tool({
      description: "Run a shell command inside the sandbox container and capture stdout/stderr/exit code. Returns timedOut/truncated flags when the command is killed by the timeout or its output exceeds the limit.",
      inputSchema: z.object({ command: z.string() }),
      execute: ({ command }) =>
        new Promise((resolve) => {
          exec(command, { cwd: root, env, timeout, maxBuffer }, (err, stdout, stderr) => {
            const code = err && typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : err ? 1 : 0;
            resolve({
              stdout: String(stdout),
              stderr: String(stderr),
              exitCode: code,
              ...(err && (err as { killed?: boolean }).killed ? { timedOut: true } : {}),
              ...(err && (err as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? { truncated: true } : {}),
            });
          });
        }),
    }),
    ls: tool({
      description: "List entries of a directory inside the sandbox.",
      inputSchema: z.object({ path: z.string().optional() }),
      execute: async ({ path: p }) => ({ entries: await readdir(resolveInRoot(root, p ?? ".")) }),
    }),
    read_file: tool({
      description: "Read a file from the sandbox filesystem.",
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path: p }) => ({ content: await readFile(resolveInRoot(root, p), "utf8") }),
    }),
    write_file: tool({
      description: "Write a file to the sandbox filesystem (creates parent dirs).",
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      execute: async ({ path: p, content }) => {
        const abs = resolveInRoot(root, p);
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, content, "utf8");
        return { ok: true as const };
      },
    }),
    edit_file: tool({
      description: "Replace the first occurrence of oldString with newString in a sandbox file.",
      inputSchema: z.object({ path: z.string(), oldString: z.string(), newString: z.string() }),
      execute: async ({ path: p, oldString, newString }) => {
        const abs = resolveInRoot(root, p);
        const cur = await readFile(abs, "utf8");
        if (!cur.includes(oldString)) throw new Error(`oldString not found in ${p}`);
        await writeFile(abs, cur.replace(oldString, newString), "utf8");
        return { ok: true as const };
      },
    }),
  };
}
