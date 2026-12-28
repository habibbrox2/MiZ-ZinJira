/**
 * MIZ Model Adapter Level 1: Native Tool Calling
 *
 * Interface and base implementation for models with native tool-calling capabilities.
 * Supports OpenCode Desktop, Codex CLI, and Claude Code CLI adapters.
 *
 * Design notes:
 - Level 1 adapters can generate and parse tool calls natively.
 - Provider detection logic distinguishes between native and text-only models.
 - Protocol message format follows Universal Action Protocol v1.0.
 - Argument validation uses normalized tool schemas from the tool registry.
*/

import { randomUUID } from "node:crypto";
import type { ToolCallMessage, ToolResult } from "../universal-action-protocol.js";
import type { ValidationResult, ApprovalClass } from "../tool-registry.js";

/** Interface for Level 1 model adapters with native tool calling. */
export interface ModelAdapterLevel1 {
  canNativeToolCalling(): boolean;
  generateToolCall(protocol: UniversalActionProtocol): ToolCallMessage;
  parseToolResult(output: string): ToolResult | null;
  validateArguments(tool: ApprovalClass, args: any): ValidationResult;
  getSupportedTools(): ApprovalClass[];
}

/** Base implementation of ModelAdapterLevel1. */
export abstract class ModelAdapterLevel1Base implements ModelAdapterLevel1 {
  abstract getProviderId(): string;

  /** Check if the provider supports native tool calling. */
  canNativeToolCalling(): boolean {
    return true;
  }

  /** Generate a tool call message following the Universal Action Protocol v1.0. */
  abstract generateToolCall(protocol: UniversalActionProtocol): ToolCallMessage;

  /** Parse model output into a tool result. Returns null when parsing fails. */
  abstract parseToolResult(output: string): ToolResult | null;

  /** Validate arguments against the tool's normalized schema. */
  abstract validateArguments(tool: ApprovalClass, args: any): ValidationResult;

  /** Get the list of tools supported by this adapter. */
  abstract getSupportedTools(): ApprovalClass[];
}

/** Universal Action Protocol v1.0 message structure. */
export interface UniversalActionProtocol {
  protocol_version: string;
  action_id: string;
  type: "tool_call" | "tool_result" | "approval_request" | "approval_decision" | "task_complete";
  tool: string;
  arguments?: Record<string, any>;
  output?: {
    result: "success" | "failure";
    data?: any;
    error?: string;
  };
  approval?: {
    decision: "approved" | "denied" | "expired" | "cancelled";
    nonce: string;
    reason?: string;
  };
}

/** Generate a UUID v4 for action IDs. */
export function generateActionId(): string {
  return randomUUID();
}

export default ModelAdapterLevel1Base;
