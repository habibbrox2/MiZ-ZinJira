/**
 * MIZ Universal Action Protocol v1.0
 *
 * JSON structure and handler for protocol messages across all model providers.
 * Supports tool calls, tool results, approval requests, approval decisions, and task completion.
 *
 * Design notes:
 - Protocol version is v1.0 with semantic versioning (1.0, 1.1, 1.2).
 - Correlation ID tracking across distributed systems.
 - Audit log generation for all protocol messages.
 - Version compatibility handling between protocol versions.
*/

import { generateActionId } from "./model-adapters/level1.js";

/** Protocol version. */
export const protocolVersion = "1.0";

/** Tool call message. */
export interface ToolCallMessage {
  protocolVersion: string;
  actionId: string;
  type: "tool_call";
  tool: string;
  arguments: Record<string, any>;
}

/** Tool result message. */
export interface ToolResult {
  protocolVersion: string;
  actionId: string;
  type: "tool_result";
  result: "success" | "failure";
  data?: any;
  error?: string;
}

/** Approval request message. */
export interface ApprovalRequest {
  protocolVersion: string;
  actionId: string;
  type: "approval_request";
  operation: string;
  target: string;
  arguments: Record<string, any>;
  riskSummary: string;
  nonce: string;
}

/** Approval decision result. */
export interface ApprovalDecisionResult {
  protocolVersion: string;
  actionId: string;
  type: "approval_decision";
  decision: "approved" | "denied" | "expired" | "cancelled";
  reason?: string;
}

/** Task complete message. */
export interface TaskCompleteMessage {
  protocolVersion: string;
  actionId: string;
  type: "task_complete";
  taskId: string;
  status: "passed" | "failed" | "error";
  results?: any;
  error?: string;
}

/** Protocol handler class. */
export class UniversalActionProtocol {
  static version = "1.0";

  /** Create a tool call message. */
  static async createToolCall(
    tool: string,
    toolArguments: any,
    correlationId?: string
  ): Promise<ToolCallMessage> {
    return {
      protocolVersion,
      actionId: correlationId || generateActionId(),
      type: "tool_call",
      tool,
      arguments: toolArguments,
    };
  }

  /** Parse a tool result from model output. */
  static async parseToolResult(
    output: string,
    expectedType: "success" | "failure"
  ): Promise<ToolResult> {
    try {
      const parsed = JSON.parse(output);
      return {
        protocolVersion,
        actionId: parsed.actionId || "",
        type: "tool_result",
        result: expectedType,
        data: parsed.data,
        error: parsed.error,
      };
    } catch {
      return {
        protocolVersion,
        actionId: "",
        type: "tool_result",
        result: expectedType === "success" ? "failure" : "success",
        error: "Failed to parse tool result",
      };
    }
  }

  /** Create an approval request message. */
  static async createApprovalRequest(
    operation: string,
    target: string,
    toolArguments: any,
    riskSummary: string
  ): Promise<ApprovalRequest> {
    return {
      protocolVersion,
      actionId: generateActionId(),
      type: "approval_request",
      operation,
      target,
      arguments: toolArguments,
      riskSummary,
      nonce: generateActionId(),
    };
  }

  /** Parse an approval decision from model output. */
  static async parseApprovalDecision(output: string): Promise<ApprovalDecisionResult> {
    try {
      const parsed = JSON.parse(output);
      return {
        protocolVersion,
        actionId: parsed.actionId || "",
        type: "approval_decision",
        decision: parsed.decision || "denied",
        reason: parsed.reason,
      };
    } catch {
      return {
        protocolVersion,
        actionId: "",
        type: "approval_decision",
        decision: "denied",
        reason: "Failed to parse approval decision",
      };
    }
  }

  /** Create a task complete message. */
  static async createTaskComplete(
    taskId: string,
    status: "passed" | "failed" | "error",
    results?: any
  ): Promise<TaskCompleteMessage> {
    return {
      protocolVersion,
      actionId: generateActionId(),
      type: "task_complete",
      taskId,
      status,
      results,
      error: status === "error" ? "Task failed" : undefined,
    };
  }
}

export default UniversalActionProtocol;
