import { describe, it, expect } from "vitest";
import { ModelAdapterLevel1Base, generateActionId, type UniversalActionProtocol } from "../../../src/model-adapters/level1.js";
import type { ToolCallMessage, ToolResult } from "../../../src/universal-action-protocol.js";
import { ApprovalClass, type ValidationResult } from "../../../src/tool-registry.js";
const baseProtocol: UniversalActionProtocol = { protocol_version: "1.0", action_id: generateActionId(), type: "tool_call", tool: ApprovalClass.miz_read_file, arguments: { target: "test.ts" } };
class TestAdapter extends ModelAdapterLevel1Base {
  getProviderId() { return "test"; }
  generateToolCall(protocol: UniversalActionProtocol): ToolCallMessage { return { protocolVersion: protocol.protocol_version, actionId: protocol.action_id, type: "tool_call", tool: protocol.tool, arguments: protocol.arguments ?? {} }; }
  parseToolResult(_output: string): ToolResult | null { return null; }
  validateArguments(_tool: ApprovalClass, _args: unknown): ValidationResult { return { valid: true, errors: [], riskScore: 0, approved: true }; }
  getSupportedTools(): ApprovalClass[] { return [ApprovalClass.miz_read_file]; }
}
describe("Model Adapter Level 1 - Native Tool Calling", () => {
  it("exposes the base adapter class", () => { expect(ModelAdapterLevel1Base).toBeDefined(); });
  it("generates a UUID-shaped action id", () => { expect(generateActionId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/); });
  it("uses Universal Action Protocol v1.0", () => { expect(baseProtocol.protocol_version).toBe("1.0"); });
  it("generates a tool call using the protocol contract", () => {
    const adapter = new TestAdapter();
    expect(adapter.canNativeToolCalling()).toBe(true);
    expect(adapter.generateToolCall(baseProtocol)).toEqual({ protocolVersion: "1.0", actionId: baseProtocol.action_id, type: "tool_call", tool: ApprovalClass.miz_read_file, arguments: { target: "test.ts" } });
  });
});
