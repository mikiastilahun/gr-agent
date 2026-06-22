import { describe, it, expect } from "vitest";
import { ConfigSchema } from "../src/config";

describe("ConfigSchema context fields", () => {
  it("defaults context to an empty object and leaves schema/template unset", () => {
    const cfg = ConfigSchema.parse({});
    expect(cfg.context).toEqual({});
    expect(cfg.contextSchema).toBeUndefined();
    expect(cfg.contextTemplate).toBeUndefined();
  });

  it("keeps provided context, contextSchema, and contextTemplate", () => {
    const cfg = ConfigSchema.parse({
      context: { organization: "Acme", environment: "production" },
      contextSchema: { type: "object", properties: { environment: { type: "string" } } },
      contextTemplate: "Org: {{organization}}",
    });
    expect(cfg.context).toEqual({ organization: "Acme", environment: "production" });
    expect(cfg.contextSchema).toMatchObject({ type: "object" });
    expect(cfg.contextTemplate).toBe("Org: {{organization}}");
  });
});
