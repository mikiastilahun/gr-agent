import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sandboxTools } from "../../src/builtins/sandbox.js";

describe("sandbox tools", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "gr-sbx-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("runs a shell command and returns stdout + exit code", async () => {
    const tools = sandboxTools({ enabled: true, rootDir: dir, inheritEnv: true });
    const result = (await tools.execute_bash.execute!({ command: "echo hi" }, {} as never)) as {
      stdout: string;
      exitCode: number;
    };
    expect(result.stdout.trim()).toBe("hi");
    expect(result.exitCode).toBe(0);
  });

  it("returns a non-zero exit code without throwing", async () => {
    const tools = sandboxTools({ enabled: true, rootDir: dir, inheritEnv: true });
    const result = (await tools.execute_bash.execute!({ command: "exit 3" }, {} as never)) as {
      exitCode: number;
    };
    expect(result.exitCode).toBe(3);
  });

  it("writes and reads a real file under rootDir", async () => {
    const tools = sandboxTools({ enabled: true, rootDir: dir, inheritEnv: true });
    await tools.write_file.execute!({ path: "note.txt", content: "data" }, {} as never);
    const read = (await tools.read_file.execute!({ path: "note.txt" }, {} as never)) as { content: string };
    expect(read.content).toBe("data");
  });

  it("refuses to escape rootDir", async () => {
    const tools = sandboxTools({ enabled: true, rootDir: dir, inheritEnv: true });
    await expect(
      tools.read_file.execute!({ path: "../../etc/passwd" }, {} as never),
    ).rejects.toThrow(/outside the sandbox/i);
  });

  it("lists entries under rootDir", async () => {
    const tools = sandboxTools({ enabled: true, rootDir: dir, inheritEnv: true });
    await tools.write_file.execute!({ path: "f.txt", content: "x" }, {} as never);
    const listed = (await tools.ls.execute!({}, {} as never)) as { entries: string[] };
    expect(listed.entries).toContain("f.txt");
  });
});
