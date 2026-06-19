import { describe, it, expect } from "vitest";
import { partToEvent } from "../src/stream-events.js";

describe("partToEvent", () => {
  it("maps text to a token event", () => {
    expect(partToEvent({ type: "text", text: "hi" })).toEqual({ type: "token", text: "hi" });
  });
  it("maps tool-call to a tool event", () => {
    expect(partToEvent({ type: "tool-call", name: "ls", args: { p: "/" } })).toEqual({
      type: "tool",
      name: "ls",
      args: { p: "/" },
    });
  });
  it("maps tool-result to a tool_result event", () => {
    expect(partToEvent({ type: "tool-result", name: "ls", result: { paths: [] } })).toEqual({
      type: "tool_result",
      name: "ls",
      content: { paths: [] },
    });
  });
  it("maps finish and error", () => {
    expect(partToEvent({ type: "finish" })).toEqual({ type: "done" });
    expect(partToEvent({ type: "error", message: "boom" })).toEqual({ type: "error", message: "boom" });
  });
});
