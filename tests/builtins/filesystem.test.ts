import { describe, it, expect } from "vitest";
import { createRunState } from "../../src/builtins/state.js";
import { virtualFilesystemTools } from "../../src/builtins/filesystem.js";

describe("virtual filesystem", () => {
  it("writes, reads, lists, and edits files in run state", async () => {
    const state = createRunState();
    const fs = virtualFilesystemTools(state);

    await fs.write_file.execute!({ path: "/a.txt", content: "hello" }, {} as never);
    expect(state.files.get("/a.txt")).toBe("hello");

    const read = await fs.read_file.execute!({ path: "/a.txt" }, {} as never);
    expect(read).toEqual({ content: "hello" });

    const listed = await fs.ls.execute!({}, {} as never);
    expect(listed).toEqual({ paths: ["/a.txt"] });

    await fs.edit_file.execute!({ path: "/a.txt", oldString: "hello", newString: "world" }, {} as never);
    expect(state.files.get("/a.txt")).toBe("world");
  });

  it("read_file throws for a missing file", async () => {
    const fs = virtualFilesystemTools(createRunState());
    await expect(fs.read_file.execute!({ path: "/nope" }, {} as never)).rejects.toThrow(/not found/i);
  });

  it("edit_file throws when oldString is absent", async () => {
    const state = createRunState();
    state.files.set("/a.txt", "abc");
    const fs = virtualFilesystemTools(state);
    await expect(
      fs.edit_file.execute!({ path: "/a.txt", oldString: "zzz", newString: "y" }, {} as never),
    ).rejects.toThrow(/not found/i);
  });
});
