/**
 * Unit tests for MIZ Argument Validator - Schema-Based Validation.
 *
 * Tests argument validation against normalized tool schemas.
*/

import { describe, it, expect } from "vitest";
import { ToolRegistry, ApprovalClass } from "../../src/tool-registry.js";
import { createArgumentValidator } from "../../src/argument-validator.js";

describe("Argument Validator - Schema-Based Validation", () => {
  it("creates argument validator with tool registry", () => {
    const registry = new ToolRegistry();
    const validator = createArgumentValidator(registry);
    expect(validator).toBeDefined();
  });

  it("validates arguments for miz_read_file", async () => {
    const registry = new ToolRegistry();
    const validator = createArgumentValidator(registry);
    const result = await validator.validate(ApprovalClass.miz_read_file, { target: "test.ts" });
    expect(result.valid).toBe(true);
    expect(result.approved).toBe(true);
    expect(result.riskScore).toBe(20);
  });

  it("fails validation when required field missing for miz_write_file", async () => {
    const registry = new ToolRegistry();
    const validator = createArgumentValidator(registry);
    const result = await validator.validate(ApprovalClass.miz_write_file, {
      target: "test.ts",
      // missing candidateContent, purpose, riskSummary
    });
    expect(result.valid).toBe(false);
    expect(result.approved).toBe(false);
    expect(result.riskScore).toBe(80);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("fails validation on type mismatch for miz_read_file", async () => {
    const registry = new ToolRegistry();
    const validator = createArgumentValidator(registry);
    const result = await validator.validate(ApprovalClass.miz_read_file, {
      target: 123, // should be string
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.field.includes("type"))).toBe(true);
  });

  it("returns unknown tool error for invalid tool", async () => {
    const registry = new ToolRegistry();
    const validator = createArgumentValidator(registry);
    const result = await validator.validate("invalid.tool" as ApprovalClass, {});
    expect(result.valid).toBe(false);
    expect(result.approved).toBe(false);
    expect(result.riskScore).toBe(100);
    expect(result.errors[0].field).toBe("tool");
  });

  it("validates arguments for miz_terminal_execute", async () => {
    const registry = new ToolRegistry();
    const validator = createArgumentValidator(registry);
    const result = await validator.validate(ApprovalClass.miz_terminal_execute, {
      command: "node --version",
      args: ["--version"],
    });
    expect(result.valid).toBe(true);
    expect(result.approved).toBe(true);
  });

  it("validates arguments for miz_search_files", async () => {
    const registry = new ToolRegistry();
    const validator = createArgumentValidator(registry);
    const result = await validator.validate(ApprovalClass.miz_search_files, {
      pattern: "*.ts",
      path: "src",
    });
    expect(result.valid).toBe(true);
    expect(result.approved).toBe(true);
  });

  it("validates arguments for miz_git_commit", async () => {
    const registry = new ToolRegistry();
    const validator = createArgumentValidator(registry);
    const result = await validator.validate(ApprovalClass.miz_git_commit, {
      message: "Commit message",
      files: ["file1.ts", "file2.ts"],
    });
    expect(result.valid).toBe(true);
    expect(result.approved).toBe(true);
  });

  it("validates arguments for miz_git_push with no required fields", async () => {
    const registry = new ToolRegistry();
    const validator = createArgumentValidator(registry);
    const result = await validator.validate(ApprovalClass.miz_git_push, {});
    expect(result.valid).toBe(true);
    expect(result.approved).toBe(true);
  });
});
