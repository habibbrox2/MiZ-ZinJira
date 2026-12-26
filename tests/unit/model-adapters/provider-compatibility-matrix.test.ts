/**
 * Universal Action Protocol v1.0 provider compatibility matrix.
 *
 * Proves which adapters actually emit and consume UAP v1.0 messages, and
 * records the uncovered adapters instead of claiming universal deployment.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PROTOCOL_VERSION,
  createApprovalDecision,
  createApprovalRequest,
  createTaskComplete,
  createToolCall,
  createToolResult,
  parseApprovalDecision,
  parseTaskComplete,
  parseToolResult,
  validateProtocolMessage,
  type ProtocolMessage,
} from "../../../src/universal-action-protocol.js";
import {
  MIZ_ACTION_DELIMITER,
  generateTextPromptWithMIZAction,
  parseModelOutput,
  protocolMessageToMIZAction,
} from "../../../src/model-adapters/level3.js";
import { createJsonToolCallPrompt, parseJsonModeOutput } from "../../../src/model-adapters/level2.js";
import { ModelAdapterRegistry, getModelAdapter } from "../../../src/model-adapters/level1.js";

const PROVIDER_UAP_COMPATIBILITY_MATRIX = [
  {
    adapter: "universal-action-protocol (core)",
    emitsUapV1: true,
    consumesUapV1: true,
    coverage: "covered",
  },
  {
    adapter: "level3-text-only",
    emitsUapV1: true,
    consumesUapV1: true,
    coverage: "covered",
  },
  {
    adapter: "level1-native-tool-calling",
    emitsUapV1: false,
    consumesUapV1: false,
    coverage: "uncovered",
  },
  {
    adapter: "level2-json-mode",
    emitsUapV1: false,
    consumesUapV1: false,
    coverage: "uncovered",
  },
  {
    adapter: "opencode-cli",
    emitsUapV1: false,
    consumesUapV1: false,
    coverage: "uncovered",
  },
  {
    adapter: "codex-cli",
    emitsUapV1: false,
    consumesUapV1: false,
    coverage: "uncovered",
  },
  {
    adapter: "claude-cli",
    emitsUapV1: false,
    consumesUapV1: false,
    coverage: "uncovered",
  },
] as const;

function sampleMessages(): ProtocolMessage[] {
  return [
    createToolCall("file.write", { target: "F:/workspace/a.txt" }, "action-001"),
    createToolResult("file.write", "success", { ok: true }),
    createApprovalRequest("file.write", "F:/workspace/a.txt", { target: "F:/workspace/a.txt" }, "Write file"),
    createApprovalDecision("approved"),
    createTaskComplete("task-1", "passed"),
  ];
}

describe("UAP v1.0 provider compatibility matrix", () => {
  it("documents exactly which adapters are covered and which are uncovered", () => {
    expect(PROTOCOL_VERSION).toBe("1.0");
    const covered = PROVIDER_UAP_COMPATIBILITY_MATRIX.filter((entry) => entry.coverage === "covered").map((entry) => entry.adapter);
    const uncovered = PROVIDER_UAP_COMPATIBILITY_MATRIX.filter((entry) => entry.coverage === "uncovered").map((entry) => entry.adapter);
    expect(covered).toEqual(["universal-action-protocol (core)", "level3-text-only"]);
    expect(uncovered).toEqual([
      "level1-native-tool-calling",
      "level2-json-mode",
      "opencode-cli",
      "codex-cli",
      "claude-cli",
    ]);
    for (const entry of PROVIDER_UAP_COMPATIBILITY_MATRIX) {
      expect(entry.emitsUapV1).toBe(entry.coverage === "covered");
      expect(entry.consumesUapV1).toBe(entry.coverage === "covered");
    }
  });

  it("core UAP v1.0 emits and strictly consumes all five message types", () => {
    const messages = sampleMessages();
    expect(messages.map((message) => message.type)).toEqual([
      "tool_call",
      "tool_result",
      "approval_request",
      "approval_decision",
      "task_complete",
    ]);

    const [toolCall, toolResult, approvalRequest, approvalDecision, taskComplete] = messages;
    expect(validateProtocolMessage(toolCall, "tool_call")).toBe(true);
    expect(validateProtocolMessage(approvalRequest, "approval_request")).toBe(true);
    expect(parseToolResult(JSON.stringify(toolResult), "success")?.type).toBe("tool_result");
    expect(parseApprovalDecision(JSON.stringify(approvalDecision))?.type).toBe("approval_decision");
    expect(parseTaskComplete(JSON.stringify(taskComplete))?.type).toBe("task_complete");

    // Plain text is never treated as a UAP result or decision.
    expect(parseToolResult("the operation was successful", "success")).toBeNull();
    expect(parseApprovalDecision("approved")).toBeNull();
    expect(parseTaskComplete("done")).toBeNull();
  });

  it("Level 3 emits and consumes UAP v1.0 for every message type", () => {
    const prompt = generateTextPromptWithMIZAction("file.write", {
      target: "F:/workspace/a.txt",
      candidateContent: "ok",
    });
    expect(prompt).toContain(MIZ_ACTION_DELIMITER);
    const emittedToolCall = parseModelOutput(prompt);
    expect(emittedToolCall?.type).toBe("tool_call");
    expect(validateProtocolMessage(emittedToolCall, "tool_call")).toBe(true);

    for (const message of sampleMessages()) {
      const wrapped = protocolMessageToMIZAction(message);
      expect(wrapped).toContain(MIZ_ACTION_DELIMITER);
      const parsed = parseModelOutput(wrapped);
      expect(parsed?.type).toBe(message.type);
      expect(parsed?.actionId).toBe(message.actionId);
      expect(validateProtocolMessage(parsed, message.type)).toBe(true);
    }
  });

  it("Level 1 has no concrete provider adapter and its registry is empty", () => {
    expect(ModelAdapterRegistry.size).toBe(0);
    for (const provider of ["opencode", "codex", "claude"]) {
      expect(getModelAdapter(provider)).toBeNull();
    }
  });

  it("Level 2 JSON mode does not emit or consume UAP v1.0 envelopes", () => {
    const prompt = createJsonToolCallPrompt("file.write", { target: "F:/workspace/a.txt" });
    expect(validateProtocolMessage(prompt, "tool_call")).toBe(false);
    expect((prompt as unknown as Record<string, unknown>).operation).toBe("tool_call");
    expect((prompt as unknown as Record<string, unknown>).type).toBeUndefined();

    // Level 2 uses its own { success, data } result envelope.
    expect(parseJsonModeOutput('{"success":true,"data":{"ok":true}}')).toEqual({ success: true, data: { ok: true } });
    expect(parseJsonModeOutput(JSON.stringify(createToolResult("file.write", "success", { ok: true })))).toBeNull();
  });

  it("OpenCode, Codex, and Claude CLI adapters do not emit or consume UAP v1.0", () => {
    for (const adapter of ["opencode", "codex", "claude"]) {
      const source = fs.readFileSync(
        path.join(process.cwd(), "src", "agents", adapter, "adapter.ts"),
        "utf8",
      );
      expect(source).not.toMatch(/universal-action-protocol|MIZ_ACTION|model-adapters/);
      expect(source).not.toContain("protocolVersion");
    }
  });
});
