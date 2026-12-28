/**
 * Unit tests for MIZ Model Adapter Level 3: Text-Only Model.
 *
 * Tests text-only model communication with `<MIZ_ACTION>...</MIZ_ACTION>` delimiters.
 * Detects model capabilities, generates text prompts, and parses action delimiters.
*/

import {describe, it, expect } from "vitest";
import {
  generateTextPrompt,
  parseTextOnlyOutput,
  requestClarification,
  generateFallbackPrompt,
  type ParsedAction
} from "../../../src/model-adapters/level3.js";

describe("Model Adapter Level 3 - Text-Only Model", () => {
  it("generateTextPrompt generates correct MIZ_ACTION format", () => {
    const prompt = generateTextPrompt("write file", "creating a new file");
    expect(prompt).toContain("<MIZ_ACTION>");
    expect(prompt).toContain("</MIZ_ACTION>");
    expect(prompt).toContain('"tool"');
    expect(prompt).toContain('"arguments"');
  });

  it("parseTextOnlyOutput parses valid MIZ_ACTION block", () => {
    const output = '<MIZ_ACTION>\n{"tool": "file.write", "arguments": {"target": "test.ts", "candidateContent": "content", "purpose": "test", "riskSummary": "risk"}}\n</MIZ_ACTION>';
    const parsed = parseTextOnlyOutput(output);
    expect(parsed).not.toBeNull();
    expect(parsed?.tool).toBe("file.write");
  });

  it("parseTextOnlyOutput returns null for invalid output", () => {
    const result = parseTextOnlyOutput("This is not a MIZ action");
    expect(result).toBeNull();
  });

  it("parseTextOnlyOutput returns null for malformed JSON", () => {
    const output = '<MIZ_ACTION>{invalid json</MIZ_ACTION>';
    const parsed = parseTextOnlyOutput(output);
    expect(parsed).toBeNull();
  });

  it("requestClarification generates clarification text", () => {
    const points = ["point 1", "point 2", "point 3"];
    const clarification = requestClarification(points);
    expect(clarification).toContain("point 1");
    expect(clarification).toContain("point 2");
    expect(clarification).toContain("point 3");
  });

  it("generateFallbackPrompt generates fallback text", () => {
    const original = "<MIZ_ACTION>...</MIZ_ACTION>";
    const error = "Parse error";
    const fallback = generateFallbackPrompt(original, error);
    expect(fallback).toContain("Parse error");
    expect(fallback).toContain(original);
  });

  it("ParsedAction type has expected structure", () => {
    const action: ParsedAction = {
      tool: "file.write",
      arguments: { target: "test.ts" },
    };
    expect(action.tool).toBe("file.write");
    expect(action.arguments).toHaveProperty("target", "test.ts");
  });
});
