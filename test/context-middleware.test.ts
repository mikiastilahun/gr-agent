import { describe, it, expect } from "vitest";
import { passthroughContextSchema, buildContextMiddleware } from "../src/context";

describe("passthroughContextSchema", () => {
  it("parses arbitrary keys without stripping them", () => {
    expect(passthroughContextSchema.parse({ a: 1, b: "x" })).toEqual({ a: 1, b: "x" });
  });
});

describe("buildContextMiddleware", () => {
  it("returns a defined middleware instance", () => {
    const mw = buildContextMiddleware({ contextTemplate: undefined });
    expect(mw).toBeDefined();
  });
});
