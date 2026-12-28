/**
 * Unit tests for MIZ Tool Registry with Schema Normalization.
 *
 * Tests tool registration, schema retrieval, and argument validation.
*/

import { describe, it, expect } from "vitest";
import { ToolRegistry, ApprovalClass, defaultToolSchemas } from "../../src/tool-registry.js";


describe("Tool Registry - Schema Normalization", () => {
  it("ToolRegistry can be instantiated", () => {
    const registry = new ToolRegistry();
    expect(registry).toBeDefined();
  });

  it("registers and retrieves schemas", () => {
    const registry = new ToolRegistry();
    const schema = registry.getSchema(ApprovalClass.miz_read_file);
    expect(schema).toBeDefined();
    expect(schema?.tool).toBe("miz.read_file");
  });

  it("getAllTools returns all registered tools", () => {
    const registry = new ToolRegistry();
    const tools = registry.getAllTools();
    expect(tools.length).toBe(8); // 8 ApprovalClass values
  });

  it("normalize converts raw schema to normalized format", () => {
    const registry = new ToolRegistry();
    const rawSchema = {
      tool: "miz.write_file",
      properties: {
        target: { type: "string", description: "File path" },
      },
      required: ["target"],
      side_effects: "write",
      risk_level: "medium",
    };
    const normalized = registry.normalize(rawSchema);
    expect(normalized.tool).toBe("miz.write_file");
    expect(normalized.side_effects).toBe("write");
    expect(normalized.risk_level).toBe("medium");
  });

  it("validateArgs validates required fields", () => {
    const registry = new ToolRegistry();
    const result = registry.validateArgs(ApprovalClass.miz_read_file, { target: "test.ts" });
    expect(result.valid).toBe(true);
    expect(result.approved).toBe(true);
  });

  it("validateArgs fails when required field missing", () => {
    const registry = new ToolRegistry();
    const result = registry.validateArgs(ApprovalClass.miz_write_file, {
      target: "test.ts",
      // missing candidateContent, purpose, riskSummary
    });
    expect(result.valid).toBe(false);
    expect(result.approved).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("validateArgs fails on type mismatch", () => {
    const registry = new ToolRegistry();
    const result = registry.validateArgs(ApprovalClass.miz_read_file, {
      target: 123, // should be string
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.field.includes("type"))).toBe(true);
  });

  it("defaultToolSchemas has all 8 tools", () => {
    expect(defaultToolSchemas.length).toBe(8);
  });

  it("defaultToolSchemas miz_read_file has correct structure", () => {
    const schema = defaultToolSchemas.find((s) => s.tool === ApprovalClass.miz_read_file);
    expect(schema).toBeDefined();
    expect(schema?.side_effects).toBe("read");
    expect(schema?.risk_level).toBe("low");
    expect(schema?.required).toContain("target");
  });

  it("defaultToolSchemas miz_terminal_execute has correct structure", () => {
    const schema = defaultToolSchemas.find((s) => s.tool === ApprovalClass.miz_terminal_execute);
    expect(schema).toBeDefined();
    expect(schema?.side_effects).toBe("execute");
    expect(schema?.risk_level).toBe("high");
    expect(schema?.required).toContain("command");
  });

  it("defaultToolSchemas miz_git_status has no side effects", () => {
    const schema = defaultToolSchemas.find((s) => s.tool === ApprovalClass.miz_git_status);
    expect(schema).toBeDefined();
    expect(schema?.side_effects).toBe("none");
    expect(schema?.risk_level).toBe("low");
  });
});
