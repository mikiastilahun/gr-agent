import { describe, it, expect } from "vitest";
import {
  ContextValidationError,
  mergeContext,
  validateContext,
  resolveContext,
  renderContextBlock,
  contextInfo,
} from "../src/context";

describe("mergeContext", () => {
  it("returns static context when no request context", () => {
    expect(mergeContext({ a: 1 }, undefined)).toEqual({ a: 1 });
  });
  it("lets request keys win over static keys", () => {
    expect(mergeContext({ env: "prod", org: "Acme" }, { env: "staging" })).toEqual({
      env: "staging",
      org: "Acme",
    });
  });
  it("deep-merges nested plain objects", () => {
    expect(mergeContext({ user: { id: 1, role: "x" } }, { user: { role: "admin" } })).toEqual({
      user: { id: 1, role: "admin" },
    });
  });
});

describe("validateContext", () => {
  const schema = {
    type: "object",
    properties: {
      environment: { type: "string", enum: ["production", "staging"] },
      retries: { type: "integer" },
    },
    required: ["organization"],
  };
  it("passes when no schema given", () => {
    expect(() => validateContext({ anything: true }, undefined)).not.toThrow();
  });
  it("throws on a missing required field", () => {
    expect(() => validateContext({ environment: "production" }, schema)).toThrow(ContextValidationError);
  });
  it("throws on a wrong type", () => {
    expect(() => validateContext({ organization: "Acme", retries: "nope" }, schema)).toThrow(
      /retries.*integer/,
    );
  });
  it("throws on an enum violation", () => {
    expect(() => validateContext({ organization: "Acme", environment: "dev" }, schema)).toThrow(
      /environment.*production, staging/,
    );
  });
  it("allows undeclared keys", () => {
    expect(() => validateContext({ organization: "Acme", extra: 42 }, schema)).not.toThrow();
  });
});

describe("resolveContext", () => {
  it("merges then validates, returning the merged context", () => {
    const config = { context: { organization: "Acme" }, contextSchema: { required: ["organization"] } };
    expect(resolveContext(config, { environment: "staging" })).toEqual({
      organization: "Acme",
      environment: "staging",
    });
  });
  it("throws ContextValidationError when the merged result is invalid", () => {
    const config = { context: {}, contextSchema: { required: ["organization"] } };
    expect(() => resolveContext(config, {})).toThrow(ContextValidationError);
  });
});

describe("renderContextBlock", () => {
  it("returns empty string for empty context and no template", () => {
    expect(renderContextBlock({}, undefined)).toBe("");
  });
  it("renders an auto ## Context block listing all keys", () => {
    const out = renderContextBlock({ organization: "Acme", environment: "production" }, undefined);
    expect(out).toBe("\n\n## Context\n- organization: Acme\n- environment: production");
  });
  it("JSON-encodes non-string values in the auto block", () => {
    expect(renderContextBlock({ tags: ["a", "b"] }, undefined)).toBe('\n\n## Context\n- tags: ["a","b"]');
  });
  it("fills a template and leaves missing keys empty", () => {
    expect(renderContextBlock({ organization: "Acme" }, "Org: {{organization}} / User: {{userId}}")).toBe(
      "\n\nOrg: Acme / User: ",
    );
  });
  it("prefixes a blank-line separator so it detaches from the base prompt", () => {
    expect(renderContextBlock({ a: 1 }, undefined).startsWith("\n\n")).toBe(true);
    expect(renderContextBlock({}, undefined)).toBe(""); // empty stays a true no-op
  });
});

describe("contextInfo", () => {
  it("lists declared keys with type and static-default flags, values omitted", () => {
    const info = contextInfo({
      context: { organization: "Acme" },
      contextSchema: { type: "object", properties: { organization: { type: "string" }, userId: { type: "string" } } },
    });
    expect(info.hasSchema).toBe(true);
    expect(info.keys).toEqual(
      expect.arrayContaining([
        { name: "organization", type: "string", hasStaticDefault: true },
        { name: "userId", type: "string", hasStaticDefault: false },
      ]),
    );
    // No raw values are present anywhere in the info payload.
    expect(JSON.stringify(info)).not.toContain("Acme");
  });
});
