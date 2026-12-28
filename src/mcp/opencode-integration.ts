/**
 * MIZ OpenCode integration — MCP tool surface.
 *
 * Per docs/architecture/overview.md §55: "OpenCode MCP adapter only if it is the
 *
 * Exposes MIZ operations as MCP tools so the user can manage workflows through
 * OpenCode Desktop. All protected operations (file writes, terminal commands, git
 * writes) require separate user approval through the approval brokers; this surface
 * only initiates, inspects, and decides approvals — it never bypasses them.
 */

import { TaskManager } from "../core/task-manager.js";
import { GitService } from "../core/git-service.js";
import { ApprovalManager } from "../security/approval-manager.js";
import { probeIsolation } from "../security/isolation-probe.js";
import { TaskOrchestrationStore, type CheckpointInput, type QueueStatus } from "../core/task-orchestration-store.js";
import type { DeepSeekHarnessBridge, DshTaskDelegation } from "../deepseek-harness-bridge.js";
import { ALL_STATES } from "../core/state-machine.js";
import type { TaskImport } from "../core/persistence.js";
import { authorizeAgentExecution } from "../agents/zinjira/agent-policy.js";
import { LocalizationAnalyzer } from "../localization/analyzer.js";
import { LocalizationGateService, isLocalizationRequired } from "../localization/quality-gate.js";
import { sanitizeExceptions } from "../localization/config.js";
import { isSafeRelativePath } from "../localization/adapters.js";
import type { LocalizationConfig, LocalizationException, SourceFileInput } from "../localization/types.js";

/** Canonical MCP tool prefix for MIZ. */
export const TOOL_PREFIX = "miz.";
/** Legacy MIZ tool prefix, kept as a backward-compatible alias. */
export const LEGACY_MIZ_TOOL_PREFIX = "made-in-zinjira.";
/** Legacy SpecWeft tool prefix, kept as a backward-compatible alias. */
export const LEGACY_TOOL_PREFIX = "specweft.";
/** All legacy tool prefixes that map to the canonical MIZ names. */
export const LEGACY_TOOL_PREFIXES = [LEGACY_MIZ_TOOL_PREFIX, LEGACY_TOOL_PREFIX] as const;

/** Map a tool name or its legacy alias to the canonical MIZ name. */
export function canonicalToolName(name: string): string {
  for (const prefix of LEGACY_TOOL_PREFIXES) {
    if (name.startsWith(prefix)) return `${TOOL_PREFIX}${name.slice(prefix.length)}`;
  }
  return name;
}

/** Wires the task + approval + git surface for MCP tool handlers. */
export interface IntegrationDeps {
  taskManager: TaskManager;
  gitService: GitService;
  approvalManager: ApprovalManager;
  orchestrationStore?: TaskOrchestrationStore;
  /**
   * Trusted host identity supplied explicitly by the MCP server wiring. It is
   * used only when a tool call omits `agentId`. If it is absent, a missing
   * identity fails closed.
   */
  trustedHostAgentId?: string;
  /** Explicit opt-in for the legacy `opencode` host alias. Default false. */
  allowLegacyOpencodeAlias?: boolean;
  /** Shared localization gate; when provided, its reports also back the TaskManager completion guard. */
  localizationGate?: LocalizationGateService;
}

/** Result shape for MCP tool calls. */
export interface McpToolResult {
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string;
}

export class OpencodeIntegration {
  private taskManager: TaskManager;
  private gitService: GitService;
  private approvalManager: ApprovalManager;
  private orchestrationStore?: TaskOrchestrationStore;
  private trustedHostAgentId?: string;
  private allowLegacyOpencodeAlias: boolean;
  private dshBridge?: DeepSeekHarnessBridge;
  private localizationAnalyzer = new LocalizationAnalyzer();
  private localizationGate: LocalizationGateService;

  constructor(deps: IntegrationDeps) {
    this.taskManager = deps.taskManager;
    this.gitService = deps.gitService;
    this.approvalManager = deps.approvalManager;
    this.orchestrationStore = deps.orchestrationStore;
    this.trustedHostAgentId = deps.trustedHostAgentId;
    this.allowLegacyOpencodeAlias = deps.allowLegacyOpencodeAlias === true;
    this.localizationGate = deps.localizationGate ?? new LocalizationGateService();
  }

  /**
   * Collect a task's changed files from explicit arguments and the latest
   * persisted queue checkpoint. Locale-style paths in this list require a
   * localization report before completion.
   */
  private async getTaskChangedFiles(taskId: string, args: Record<string, unknown>): Promise<string[]> {
    const changedFiles: string[] = [];
    if (Array.isArray(args.changedFiles)) {
      for (const filePath of args.changedFiles) {
        if (typeof filePath === "string" && filePath.trim().length > 0) changedFiles.push(filePath);
      }
    }
    if (this.orchestrationStore) {
      const checkpoint = await this.orchestrationStore.getCheckpoint(taskId);
      if (checkpoint) {
        for (const filePath of checkpoint.changedFiles) {
          if (typeof filePath === "string" && filePath.trim().length > 0) changedFiles.push(filePath);
        }
      }
    }
    return changedFiles;
  }

  private async getDshBridge(): Promise<DeepSeekHarnessBridge> {
    if (this.dshBridge) return this.dshBridge;
    let module: typeof import("../deepseek-harness-bridge.js");
    try {
      module = await import("../deepseek-harness-bridge.js");
    } catch {
      throw new Error("DeepSeek Harness integration is not available in this package build");
    }
    this.dshBridge = new module.DeepSeekHarnessBridge({
      config: {},
      orchestrationStore: this.orchestrationStore,
      approvalManager: this.approvalManager,
    });
    return this.dshBridge;
  }

  /** All MCP tools exposed to OpenCode Desktop, with input schemas. */
  getTools() {
    const tools = [
      {
        name: "miz.create_task",
        description: "Create a new MIZ task in a project.",
        inputSchema: {
          type: "object" as const,
          properties: {
            projectId: { type: "string" },
            title: { type: "string" },
            description: { type: "string" },
            classification: { type: "string", enum: ["small", "medium", "complex", "critical"] },
            priority: { type: "string", enum: ["low", "normal", "high"] },
          },
          required: ["projectId", "title", "description"],
        },
      },
      {
        name: "miz.get_task",
        description: "Get the status of a MIZ task.",
        inputSchema: {
          type: "object" as const,
          properties: { taskId: { type: "string" } },
          required: ["taskId"],
        },
      },
      {
        name: "miz.list_tasks",
        description: "List MIZ tasks, optionally filtered by status or project.",
        inputSchema: {
          type: "object" as const,
          properties: {
            status: { type: "string" },
            projectId: { type: "string" },
          },
        },
      },
      {
        name: "miz.transition_task",
        description: "Advance a task through its validated lifecycle. Implementation start/completion/failure require the active project lock.",
        inputSchema: {
          type: "object" as const,
          properties: {
            taskId: { type: "string" },
            nextStatus: { type: "string", enum: [...ALL_STATES] },
            ownerSessionId: { type: "string" },
            lockToken: { type: "string" },
            changedFiles: { type: "array", items: { type: "string" } },
          },
          required: ["taskId", "nextStatus"],
        },
      },
      {
        name: "miz.queue.list",
        description: "List persistent FIFO queue entries for a project.",
        inputSchema: {
          type: "object" as const,
          properties: {
            projectId: { type: "string" },
            status: { type: "string", enum: ["queued", "active", "paused", "completed", "cancelled"] },
          },
        },
      },
      {
        name: "miz.queue.claim_next",
        description: "Atomically claim the next FIFO task and acquire the project's execution lease.",
        inputSchema: {
          type: "object" as const,
          properties: {
            projectId: { type: "string" },
            ownerSessionId: { type: "string" },
            leaseMs: { type: "number" },
            waitMs: { type: "number", description: "Optional wait for a preceding task's lease to release (max 120000 ms)." },
          },
          required: ["projectId", "ownerSessionId"],
        },
      },
      {
        name: "miz.queue.heartbeat",
        description: "Renew an owned project execution lease.",
        inputSchema: {
          type: "object" as const,
          properties: {
            projectId: { type: "string" },
            taskId: { type: "string" },
            ownerSessionId: { type: "string" },
            lockToken: { type: "string" },
            leaseMs: { type: "number" },
          },
          required: ["projectId", "taskId", "ownerSessionId", "lockToken"],
        },
      },
      {
        name: "miz.queue.release",
        description: "Release an owned execution lease after completing, pausing, or re-queuing the task.",
        inputSchema: {
          type: "object" as const,
          properties: {
            projectId: { type: "string" },
            taskId: { type: "string" },
            ownerSessionId: { type: "string" },
            lockToken: { type: "string" },
            outcome: { type: "string", enum: ["completed", "paused", "queued"] },
            changedFiles: { type: "array", items: { type: "string" } },
          },
          required: ["projectId", "taskId", "ownerSessionId", "lockToken", "outcome"],
        },
      },
      {
        name: "miz.queue.checkpoint",
        description: "Persist an integrity-protected checkpoint for the currently owned task.",
        inputSchema: {
          type: "object" as const,
          properties: {
            taskId: { type: "string" },
            projectId: { type: "string" },
            ownerSessionId: { type: "string" },
            lockToken: { type: "string" },
            userRequest: { type: "string" },
            specificationHash: { type: "string" },
            completedSteps: { type: "array", items: { type: "string" } },
            remainingSteps: { type: "array", items: { type: "string" } },
            nextAction: { type: "string" },
            changedFiles: { type: "array", items: { type: "string" } },
            git: { type: "object", properties: { branch: { type: "string" }, head: { type: "string" } } },
            tests: { type: "array", items: { type: "object", properties: {
              command: { type: "string" }, result: { type: "string", enum: ["passed", "failed", "skipped", "running"] }, summary: { type: "string" }
            }, required: ["command", "result"] } },
            knownBlockers: { type: "array", items: { type: "string" } },
            agent: { type: "object", properties: {
              kind: { type: "string", enum: ["opencode", "codex", "claude"] }, sessionId: { type: "string" },
              model: { type: "string" }, provider: { type: "string" }
            } },
          },
          required: ["taskId", "projectId", "ownerSessionId", "lockToken", "userRequest", "completedSteps", "remainingSteps", "nextAction", "changedFiles", "git", "tests", "knownBlockers", "agent"],
        },
      },
      {
        name: "miz.queue.prepare_model_switch",
        description: "Checkpoint the active task before a model switch; the project lease remains held.",
        inputSchema: {
          type: "object" as const,
          properties: {
            taskId: { type: "string" }, projectId: { type: "string" }, ownerSessionId: { type: "string" }, lockToken: { type: "string" },
            userRequest: { type: "string" }, specificationHash: { type: "string" },
            completedSteps: { type: "array", items: { type: "string" } }, remainingSteps: { type: "array", items: { type: "string" } },
            nextAction: { type: "string" }, changedFiles: { type: "array", items: { type: "string" } },
            git: { type: "object", properties: { branch: { type: "string" }, head: { type: "string" } } },
            tests: { type: "array", items: { type: "object", properties: {
              command: { type: "string" }, result: { type: "string", enum: ["passed", "failed", "skipped", "running"] }, summary: { type: "string" }
            }, required: ["command", "result"] } },
            knownBlockers: { type: "array", items: { type: "string" } },
            agent: { type: "object", properties: {
              kind: { type: "string", enum: ["opencode", "codex", "claude"] }, sessionId: { type: "string" },
              model: { type: "string" }, provider: { type: "string" }
            } },
          },
          required: ["taskId", "projectId", "ownerSessionId", "lockToken", "userRequest", "completedSteps", "remainingSteps", "nextAction", "changedFiles", "git", "tests", "knownBlockers", "agent"],
        },
      },
      {
        name: "miz.queue.resume_ack",
        description: "Acknowledge the exact checkpoint before the replacement model resumes editing.",
        inputSchema: {
          type: "object" as const,
          properties: {
            projectId: { type: "string" }, taskId: { type: "string" }, ownerSessionId: { type: "string" },
            lockToken: { type: "string" }, expectedCheckpointHash: { type: "string" },
          },
          required: ["projectId", "taskId", "ownerSessionId", "lockToken", "expectedCheckpointHash"],
        },
      },
      {
        name: "miz.dsh.status",
        description: "Report DeepSeek Harness CLI availability, active delegations, and queued count for a project.",
        inputSchema: { type: "object" as const, properties: { projectId: { type: "string" } } },
      },
      {
        name: "miz.dsh.execute",
        description: "Delegate a task to the DeepSeek Harness CLI (or the native read/test/status fallback when no CLI exists). Write-like operations can require approval.",
        inputSchema: {
          type: "object" as const,
          properties: {
            taskId: { type: "string" },
            projectId: { type: "string" },
            userRequest: { type: "string" },
            allowedOperations: { type: "array", items: { type: "string" } },
            forbiddenOperations: { type: "array", items: { type: "string" } },
            timeoutMs: { type: "number" },
            requireApprovalForWrites: { type: "boolean" },
            targetPath: { type: "string" },
            approvalId: { type: "string" },
            userId: { type: "string" },
          },
          required: ["taskId", "projectId", "userRequest", "allowedOperations"],
        },
      },
      {
        name: "miz.dsh.cancel",
        description: "Cancel a running DeepSeek Harness delegation by OpenCode task ID.",
        inputSchema: { type: "object" as const, properties: { taskId: { type: "string" } }, required: ["taskId"] },
      },
      {
        name: "miz.dsh.get_result",
        description: "Retrieve the last DeepSeek Harness execution result for a task ID.",
        inputSchema: { type: "object" as const, properties: { taskId: { type: "string" } }, required: ["taskId"] },
      },
      {
        name: "miz.queue.lock_status",
        description: "Inspect the current execution lease for a project.",
        inputSchema: { type: "object" as const, properties: { projectId: { type: "string" } }, required: ["projectId"] },
      },
      {
        name: "miz.queue.recover",
        description: "Recover expired execution leases by invalidating the old fencing token; checkpointed tasks return to FIFO for verified resume.",
        inputSchema: { type: "object" as const, properties: {} },
      },
      {
        name: "miz.queue.requeue",
        description: "Move a paused task back to the FIFO queue. To revive a user-stopped task, callerSessionId must match the task's requesting session.",
        inputSchema: { type: "object" as const, properties: { taskId: { type: "string" }, callerSessionId: { type: "string" } }, required: ["taskId"] },
      },
      {
        name: "miz.queue.cancel_active",
        description: "Explicitly cancel the active task only when the caller supplies the current owner session and fencing token.",
        inputSchema: {
          type: "object" as const,
          properties: {
            projectId: { type: "string" },
            taskId: { type: "string" },
            ownerSessionId: { type: "string" },
            lockToken: { type: "string" },
          },
          required: ["projectId", "taskId", "ownerSessionId", "lockToken"],
        },
      },
      {
        name: "miz.cancel_task",
        description: "Cancel a queued or paused MIZ task. Active tasks cannot be cancelled through this tool and require an explicit owner/user cancellation workflow.",
        inputSchema: {
          type: "object" as const,
          properties: { taskId: { type: "string" }, reason: { type: "string" } },
          required: ["taskId"],
        },
      },
      {
        name: "miz.finish",
        description: "Finish a MIZ task by transitioning it to COMPLETED status. Requires active project execution lock.",
        inputSchema: {
          type: "object" as const,
          properties: { taskId: { type: "string" }, changedFiles: { type: "array", items: { type: "string" } } },
          required: ["taskId"],
        },
      },
      {
        name: "miz.list_approvals",
        description: "List pending approvals for a task (or all tasks if omitted).",
        inputSchema: {
          type: "object" as const,
          properties: { taskId: { type: "string" } },
        },
      },
      {
        name: "miz.decide_approval",
        description: "Approve or deny a pending approval request.",
        inputSchema: {
          type: "object" as const,
          properties: {
            approvalId: { type: "string" },
            decision: { type: "string", enum: ["approved", "denied"] },
            decidedBy: { type: "string" },
          },
          required: ["approvalId", "decision", "decidedBy"],
        },
      },
      {
        name: "miz.probe_isolation",
        description: "Run the read-only Windows isolation capability probe.",
        inputSchema: { type: "object" as const, properties: {} },
      },
      // ---- Localization Quality Engine (Zinjira-authorized, content-only inputs) ----
      {
        name: "miz.localization.analyze",
        description: "Analyze provided localization files (inline content only) and store a content-hashed quality report for the task.",
        inputSchema: {
          type: "object" as const,
          properties: {
            projectId: { type: "string" }, taskId: { type: "string" },
            executionId: { type: "string" }, sourceRevision: { type: "string" },
            agentId: { type: "string" },
            sourceLocale: { type: "string" },
            requiredLocales: { type: "array", items: { type: "string" } },
            allowMixedLanguage: { type: "boolean" },
            changedFiles: { type: "array", items: { type: "string" } },
            files: { type: "array", items: { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, locale: { type: "string" } }, required: ["path", "content"] } },
            exceptions: { type: "array", items: { type: "object", properties: { ruleId: { type: "string" }, filePath: { type: "string" }, key: { type: "string" }, locale: { type: "string" }, justification: { type: "string" }, approved: { type: "boolean" }, approvedBy: { type: "string" } }, required: ["ruleId", "justification", "approved"] } },
          },
          required: ["projectId", "taskId", "files"],
        },
      },
      {
        name: "miz.localization.validate",
        description: "Run deterministic localization validation on provided files and return the quality-gate decision.",
        inputSchema: {
          type: "object" as const,
          properties: {
            projectId: { type: "string" }, taskId: { type: "string" }, agentId: { type: "string" },
            sourceLocale: { type: "string" },
            files: { type: "array", items: { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, locale: { type: "string" } }, required: ["path", "content"] } },
          },
          required: ["projectId", "taskId", "files"],
        },
      },
      {
        name: "miz.localization.report",
        description: "Return the stored localization quality report for a task.",
        inputSchema: { type: "object" as const, properties: { taskId: { type: "string" }, agentId: { type: "string" } }, required: ["taskId"] },
      },
      {
        name: "miz.localization.quality_gate",
        description: "Evaluate the localization completion gate for a task, including staleness against current files.",
        inputSchema: {
          type: "object" as const,
          properties: {
            taskId: { type: "string" }, agentId: { type: "string" },
            requireLocalization: { type: "boolean" },
            files: { type: "array", items: { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, locale: { type: "string" } }, required: ["path", "content"] } },
          },
          required: ["taskId"],
        },
      },
      {
        name: "miz.localization.exceptions",
        description: "Inspect which localization exceptions are approved. Unapproved or unjustified entries are ignored and can never relax the gate.",
        inputSchema: {
          type: "object" as const,
          properties: {
            agentId: { type: "string" },
            exceptions: { type: "array", items: { type: "object", properties: { ruleId: { type: "string" }, filePath: { type: "string" }, key: { type: "string" }, locale: { type: "string" }, justification: { type: "string" }, scope: { type: "string" }, approved: { type: "boolean" }, approvedBy: { type: "string" } }, required: ["ruleId", "justification", "approved"] } },
          },
        },
      },
      // ---- Git (read-only, no approval required) ----
      {
        name: "miz.git.status",
        description: "Get the working tree status for a project (read-only).",
        inputSchema: {
          type: "object" as const,
          properties: { cwd: { type: "string" } },
          required: ["cwd"],
        },
      },
      {
        name: "miz.git.diff",
        description: "Get the working tree diff for a project (read-only).",
        inputSchema: {
          type: "object" as const,
          properties: { cwd: { type: "string" } },
          required: ["cwd"],
        },
      },
      {
        name: "miz.git.log",
        description: "Get the commit log for a project (read-only).",
        inputSchema: {
          type: "object" as const,
          properties: { cwd: { type: "string" } },
          required: ["cwd"],
        },
      },
      {
        name: "miz.git.branch",
        description: "List branches for a project (read-only).",
        inputSchema: {
          type: "object" as const,
          properties: { cwd: { type: "string" } },
          required: ["cwd"],
        },
      },
      // ---- Git (write, requires separate explicit approval) ----
      {
        name: "miz.git.request_commit",
        description: "Request approval to commit changes in a project.",
        inputSchema: {
          type: "object" as const,
          properties: {
            cwd: { type: "string" },
            message: { type: "string" },
            taskId: { type: "string" },
            userId: { type: "string" },
            sessionId: { type: "string" },
          },
          required: ["cwd", "message", "taskId", "userId", "sessionId"],
        },
      },
      {
        name: "miz.git.request_push",
        description: "Request approval to push changes to a remote.",
        inputSchema: {
          type: "object" as const,
          properties: {
            cwd: { type: "string" },
            remote: { type: "string" },
            branch: { type: "string" },
            taskId: { type: "string" },
            userId: { type: "string" },
            sessionId: { type: "string" },
          },
          required: ["cwd", "remote", "branch", "taskId", "userId", "sessionId"],
        },
      },
      {
        name: "miz.git.request_merge",
        description: "Request approval to merge a branch.",
        inputSchema: {
          type: "object" as const,
          properties: {
            cwd: { type: "string" },
            branch: { type: "string" },
            taskId: { type: "string" },
            userId: { type: "string" },
            sessionId: { type: "string" },
          },
          required: ["cwd", "branch", "taskId", "userId", "sessionId"],
        },
      },
      {
        name: "miz.git.execute",
        description: "Execute an approved git operation (commit/push/merge). Consumes the approval nonce.",
        inputSchema: {
          type: "object" as const,
          properties: {
            approvalId: { type: "string" },
            nonce: { type: "string" },
            operation: { type: "string", enum: ["commit", "push", "merge"] },
            cwd: { type: "string" },
          },
          required: ["approvalId", "nonce", "operation", "cwd"],
        },
      },
    ];
    // Backward-compatible aliases: legacy MIZ and SpecWeft tool
    // names stay listed and callable while callers migrate to the miz.* names.
    const legacyAliases = LEGACY_TOOL_PREFIXES.flatMap((prefix) =>
      tools.map((tool) => ({
        ...tool,
        name: `${prefix}${tool.name.slice(TOOL_PREFIX.length)}`,
        description: `Legacy alias of ${tool.name}. ${tool.description}`,
      })),
    );
    return [...tools, ...legacyAliases];
  }

  /** Dispatch an MCP tool call. */
  async callTool(name: string, args: unknown): Promise<McpToolResult> {
    const toolName = canonicalToolName(name);
    try {
      // Every MCP tool call passes through the Zinjira exclusive-agent guard.
      // A missing agentId uses only the trusted host identity passed by the MCP
      // server wiring. If that identity is absent, the call fails closed. The
      // legacy opencode alias works only with explicit configuration.
      const rawArgs = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
      const hasExplicitAgentId =
        Object.prototype.hasOwnProperty.call(rawArgs, "agentId") && rawArgs.agentId !== undefined;
      const requestedAgent = hasExplicitAgentId
        ? (rawArgs.agentId as string | null | undefined)
        : this.trustedHostAgentId;
      const projectIdForAuth = typeof rawArgs.projectId === "string" ? rawArgs.projectId : "unknown";
      const taskIdForAuth = typeof rawArgs.taskId === "string" ? rawArgs.taskId : "unknown";
      const authorization = authorizeAgentExecution({
        projectId: projectIdForAuth,
        taskId: taskIdForAuth,
        agentId: requestedAgent,
        action: "mcp",
        allowLegacyOpencodeAlias: this.allowLegacyOpencodeAlias,
      });
      if (!authorization.allowed) {
        return { ok: false, error: `Agent authorization denied (${authorization.ruleId}): ${authorization.reason}` };
      }
      switch (toolName) {
        case "miz.create_task": {
          const { projectId, title, description, classification, priority } = args as {
            projectId: string;
            title: string;
            description: string;
            classification?: string;
            priority?: string;
          };
          const task = await this.taskManager.createTask({
            projectId,
            title,
            description,
            classification: (classification as any) ?? "small",
            priority: (priority as any) ?? "normal",
          });
          const queueEntry = await this.orchestrationStore?.getQueueEntry(task.id);
          return {
            ok: true,
            data: {
              taskId: task.id,
              status: task.status,
              queueStatus: queueEntry?.status,
              queueSequence: queueEntry?.sequence,
            },
          };
        }
        case "miz.get_task": {
          const { taskId } = args as { taskId: string };
          const task = this.taskManager.getTask(taskId);
          if (!task) return { ok: false, error: `Task ${taskId} not found` };
          return { ok: true, data: task };
        }
        case "miz.list_tasks": {
          const { status, projectId } = args as {
            status?: string;
            projectId?: string;
          };
          const tasks = this.taskManager.listTasks({ status, projectId });
          return { ok: true, data: tasks };
        }
        case "miz.transition_task": {
          const { taskId, nextStatus, ownerSessionId, lockToken } = args as {
            taskId: string;
            nextStatus: TaskImport["status"];
            ownerSessionId?: string;
            lockToken?: string;
          };
          if (nextStatus === "COMPLETED") {
            const changedFiles = await this.getTaskChangedFiles(
              taskId,
              args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {},
            );
            const gate = this.localizationGate.checkCompletion({ taskId, changedFiles });
            if (!gate.allowed) {
              return { ok: false, error: `Localization quality gate blocked completion (${gate.status}): ${gate.reason}` };
            }
          }
          const execution = ownerSessionId && lockToken ? { ownerSessionId, lockToken } : undefined;
          const result = await this.taskManager.transitionTask(taskId, nextStatus, execution);
          return result.ok ? { ok: true, data: result.task } : { ok: false, error: result.reason };
        }
        case "miz.queue.list": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const { projectId, status } = args as { projectId?: string; status?: QueueStatus };
          return { ok: true, data: await this.orchestrationStore.listQueue({ projectId, status }) };
        }
        case "miz.queue.claim_next": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const { projectId, ownerSessionId, leaseMs, waitMs } = args as {
            projectId: string; ownerSessionId: string; leaseMs?: number; waitMs?: number;
          };
          const waitUntil = Date.now() + Math.max(0, Math.min(waitMs ?? 0, 120_000));
          let claimed = await this.orchestrationStore.claimNext({
            projectId, ownerSessionId, ownerPid: process.pid, leaseMs, maxAutoResumeAttempts: 3,
          });
          while (!claimed && Date.now() < waitUntil) {
            const pending = await this.orchestrationStore.listQueue({ projectId, status: "queued" });
            // Stop waiting when nothing is claimable: every queued task is
            // either user-stopped or auto-resume-budget-exhausted.
            let claimable = false;
            for (const entry of pending) {
              if (entry.requestedBySessionId && await this.orchestrationStore.isAutoResumeSuppressed(entry.requestedBySessionId)) continue;
              if ((await this.orchestrationStore.getAutoResumeAttempts(entry.taskId)) >= 3) continue;
              claimable = true;
              break;
            }
            if (!claimable) break;
            await new Promise((resolve) => setTimeout(resolve, 500));
            claimed = await this.orchestrationStore.claimNext({
              projectId, ownerSessionId, ownerPid: process.pid, leaseMs, maxAutoResumeAttempts: 3,
            });
          }
          return {
            ok: true,
            data: claimed ?? {
              claimed: false,
              reason: waitMs ? "No queued task became claimable before the wait deadline" : "No queued task is available or the project is already locked",
            },
          };
        }
        case "miz.queue.heartbeat": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const input = args as { projectId: string; taskId: string; ownerSessionId: string; lockToken: string; leaseMs?: number };
          return { ok: true, data: await this.orchestrationStore.heartbeat(input) };
        }
        case "miz.queue.release": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const input = args as { projectId: string; taskId: string; ownerSessionId: string; lockToken: string; outcome: "completed" | "paused" | "queued" };
          if (input.outcome === "completed") {
            // Localization completion gate: a task that requires localization
            // validation cannot complete with a missing, stale, invalid, or failed report.
            const changedFiles = await this.getTaskChangedFiles(
              input.taskId,
              args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {},
            );
            const gate = this.localizationGate.checkCompletion({ taskId: input.taskId, changedFiles });
            if (!gate.allowed) {
              return { ok: false, error: `Localization quality gate blocked completion (${gate.status}): ${gate.reason}` };
            }
            if (this.taskManager.getTask(input.taskId)) {
              const result = await this.taskManager.transitionTask(input.taskId, "COMPLETED", {
                ownerSessionId: input.ownerSessionId,
                lockToken: input.lockToken,
              });
              return result.ok ? { ok: true, data: result.task } : { ok: false, error: result.reason };
            }
          }
          return { ok: true, data: await this.orchestrationStore.release(input) };
        }
        case "miz.queue.checkpoint": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const input = args as CheckpointInput & { ownerSessionId: string; lockToken: string };
          return { ok: true, data: await this.orchestrationStore.saveCheckpoint(input) };
        }
        case "miz.queue.prepare_model_switch": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const input = args as CheckpointInput & { ownerSessionId: string; lockToken: string };
          const checkpoint = await this.orchestrationStore.prepareModelSwitch(input);
          return {
            ok: true,
            data: {
              checkpoint,
              resumeInstruction: `Resume the same task ${checkpoint.taskId}. Do not start another task. First read this checkpoint, verify the current Git state and changed files, acknowledge checkpoint hash ${checkpoint.integritySha256} with miz.queue.resume_ack, then continue from: ${checkpoint.nextAction}`,
            },
          };
        }
        case "miz.queue.resume_ack": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const input = args as { projectId: string; taskId: string; ownerSessionId: string; lockToken: string; expectedCheckpointHash: string };
          return { ok: true, data: await this.orchestrationStore.acknowledgeResume(input) };
        }
        case "miz.dsh.status": {
          const { projectId } = args as { projectId?: string };
          const bridge = await this.getDshBridge();
          return { ok: true, data: await bridge.getStatus(projectId) };
        }
        case "miz.dsh.execute": {
          const input = args as {
            taskId: string; projectId: string; userRequest: string;
            allowedOperations?: string[]; forbiddenOperations?: string[];
            timeoutMs?: number; requireApprovalForWrites?: boolean;
            targetPath?: string; approvalId?: string; userId?: string;
          };
          const delegation: DshTaskDelegation = {
            openCodeTaskId: input.taskId,
            projectId: input.projectId,
            userRequest: input.userRequest,
            allowedOperations: input.allowedOperations ?? [],
            forbiddenOperations: input.forbiddenOperations ?? [],
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
            ...(input.requireApprovalForWrites !== undefined ? { requireApprovalForWrites: input.requireApprovalForWrites } : {}),
            ...(input.targetPath ? { targetPath: input.targetPath } : {}),
            ...(input.approvalId ? { approvalId: input.approvalId } : {}),
            ...(input.userId ? { userId: input.userId } : {}),
          };
          const bridge = await this.getDshBridge();
          return { ok: true, data: await bridge.executeTask(delegation) };
        }
        case "miz.dsh.cancel": {
          const { taskId } = args as { taskId: string };
          const bridge = await this.getDshBridge();
          return { ok: true, data: { cancelled: bridge.cancelTask(taskId) } };
        }
        case "miz.dsh.get_result": {
          const { taskId } = args as { taskId: string };
          const bridge = await this.getDshBridge();
          return { ok: true, data: bridge.getResult(taskId) ?? { found: false } };
        }
        case "miz.queue.lock_status": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const { projectId } = args as { projectId: string };
          return { ok: true, data: await this.orchestrationStore.getLockStatus(projectId) ?? { locked: false } };
        }
        case "miz.queue.recover": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          return { ok: true, data: await this.orchestrationStore.recoverExpiredLeases() };
        }
        case "miz.queue.requeue": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const { taskId, callerSessionId } = args as { taskId: string; callerSessionId?: string };
          const entry = await this.orchestrationStore.getQueueEntry(taskId);
          if (entry?.requestedBySessionId && callerSessionId && callerSessionId !== entry.requestedBySessionId) {
            return { ok: false, error: "queue.requeue callerSessionId must match the task's requesting session to revive user-stopped work" };
          }
          if (callerSessionId && callerSessionId === entry?.requestedBySessionId) {
            // The requesting session itself asks to revive its stopped task:
            // clear suppression and reset only this task's budgets.
            await this.orchestrationStore.clearAutoResumeSuppressionForTask(taskId);
          }
          return { ok: true, data: await this.orchestrationStore.requeuePaused(taskId) };
        }
        case "miz.queue.cancel_active": {
          if (!this.orchestrationStore) return { ok: false, error: "Persistent orchestration store is not configured" };
          const input = args as {
            projectId: string;
            taskId: string;
            ownerSessionId: string;
            lockToken: string;
          };
          if (this.taskManager.getTask(input.taskId)) {
            const cancelled = await this.taskManager.cancelActiveTask(input.taskId, {
              ownerSessionId: input.ownerSessionId,
              lockToken: input.lockToken,
            });
            return cancelled
              ? { ok: true, data: { taskId: input.taskId, status: "CANCELLED" } }
              : { ok: false, error: "Active task cancellation was rejected" };
          }
          return { ok: true, data: await this.orchestrationStore.cancelActiveTask(input) };
        }
        case "miz.cancel_task": {
          const { taskId, reason } = args as { taskId: string; reason?: string };
          const ok = await this.taskManager.cancelTask(taskId, reason);
          return { ok, ...(ok ? { data: { cancelled: true } } : { error: `Cannot cancel task ${taskId}` }) };
        }
        case "miz.finish": {
          const { taskId, changedFiles } = args as { taskId: string; changedFiles?: string[] };
          if (!taskId) return { ok: false, error: "taskId is required" };
          const gate = this.localizationGate.checkCompletion({ taskId, changedFiles });
          if (!gate.allowed) {
            return { ok: false, error: `Localization quality gate blocked completion (${gate.status}): ${gate.reason}` };
          }
          const result = await this.taskManager.transitionTask(taskId, "COMPLETED", undefined);
          return result.ok ? { ok: true, data: result.task } : { ok: false, error: result.reason };
        }
        case "miz.list_approvals": {
          const { taskId } = args as { taskId?: string };
          const approvals = this.approvalManager.listPendingApprovals(taskId);
          return { ok: true, data: approvals };
        }
        case "miz.decide_approval": {
          const { approvalId, decision, decidedBy } = args as {
            approvalId: string;
            decision: "approved" | "denied";
            decidedBy: string;
          };
          const result = await this.approvalManager.decideApproval(approvalId, decision, decidedBy);
          if (!result.ok) return { ok: false, error: result.reason };
          return { ok: true, data: { approvalId, decision: result.record.decision } };
        }
        case "miz.probe_isolation": {
          const result = probeIsolation();
          return { ok: true, data: result };
        }
        // ---- Localization Quality Engine ----
        case "miz.localization.analyze":
        case "miz.localization.validate": {
          const input = args as {
            projectId: string; taskId: string; executionId?: string; sourceRevision?: string;
            agentId?: string; sourceLocale?: string; requiredLocales?: string[];
            allowMixedLanguage?: boolean; changedFiles?: string[];
            files: Array<{ path: string; content: string; locale?: string }>;
            exceptions?: LocalizationException[];
          };
          if (!Array.isArray(input.files)) return { ok: false, error: "files must be an array of { path, content }" };
          if (input.files.length > 500) return { ok: false, error: "Too many files for a single localization analysis (max 500)" };
          const files: SourceFileInput[] = [];
          for (const f of input.files) {
            if (!f || typeof f.path !== "string" || typeof f.content !== "string") {
              return { ok: false, error: "Each file must have string path and content" };
            }
            if (!isSafeRelativePath(f.path)) {
              return { ok: false, error: `Unsafe file path rejected: ${f.path}` };
            }
            if (f.locale !== undefined && typeof f.locale !== "string") {
              return { ok: false, error: `Invalid locale for ${f.path}` };
            }
            files.push({ path: f.path, content: f.content, ...(f.locale ? { locale: f.locale } : {}) });
          }
          if (input.changedFiles && (!Array.isArray(input.changedFiles) || input.changedFiles.some((p) => typeof p !== "string" || !isSafeRelativePath(p)))) {
            return { ok: false, error: "changedFiles must contain safe relative paths" };
          }
          const config: Partial<LocalizationConfig> = {
            ...(input.sourceLocale ? { sourceLocale: input.sourceLocale } : {}),
            ...(Array.isArray(input.requiredLocales) ? { requiredLocales: input.requiredLocales.filter((l): l is string => typeof l === "string") } : {}),
            ...(typeof input.allowMixedLanguage === "boolean" ? { allowMixedLanguage: input.allowMixedLanguage } : {}),
            exceptions: sanitizeExceptions(input.exceptions),
          };
          const report = this.localizationAnalyzer.analyze({
            projectId: input.projectId,
            taskId: input.taskId,
            ...(input.executionId ? { executionId: input.executionId } : {}),
            ...(input.sourceRevision ? { sourceRevision: input.sourceRevision } : {}),
            agentId: "zinjira",
            files,
            ...(input.changedFiles ? { changedFiles: input.changedFiles } : {}),
            config,
          });
          this.localizationGate.recordReport(report, files);
          if (isLocalizationRequired(files.map((f) => f.path))) {
            this.localizationGate.requireLocalization(input.taskId);
          }
          if (toolName === "miz.localization.validate") {
            return { ok: true, data: { valid: report.qualityGateStatus === "PASS", qualityGateStatus: report.qualityGateStatus, errors: report.errors, warnings: report.warnings, suggestions: report.suggestions, contentHash: report.contentHash } };
          }
          return { ok: true, data: report };
        }
        case "miz.localization.report": {
          const { taskId } = args as { taskId: string };
          const report = this.localizationGate.getReport(taskId);
          if (!report) return { ok: false, error: `No localization report found for task ${taskId}` };
          return { ok: true, data: report };
        }
        case "miz.localization.quality_gate": {
          const input = args as {
            taskId: string; requireLocalization?: boolean;
            files?: Array<{ path: string; content: string; locale?: string }>;
          };
          let files: SourceFileInput[] | undefined;
          if (input.files !== undefined) {
            if (!Array.isArray(input.files)) return { ok: false, error: "files must be an array" };
            files = [];
            for (const f of input.files) {
              if (!f || typeof f.path !== "string" || typeof f.content !== "string" || !isSafeRelativePath(f.path)) {
                return { ok: false, error: "Each file must have a safe relative path and string content" };
              }
              files.push({ path: f.path, content: f.content, ...(f.locale ? { locale: f.locale } : {}) });
            }
          }
          const result = this.localizationGate.checkCompletion({
            taskId: input.taskId,
            ...(files ? { files } : {}),
            ...(typeof input.requireLocalization === "boolean" ? { requireLocalization: input.requireLocalization } : {}),
          });
          return { ok: true, data: result };
        }
        case "miz.localization.exceptions": {
          const { exceptions } = args as { exceptions?: LocalizationException[] };
          const approved = sanitizeExceptions(exceptions);
          return { ok: true, data: { approved, ignoredCount: Array.isArray(exceptions) ? exceptions.length - approved.length : 0 } };
        }
        // ---- Git read-only ----
        case "miz.git.status": {
          const { cwd } = args as { cwd: string };
          const result = await this.gitService.status(cwd);
          return { ok: result.exitCode === 0, data: { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, error: result.exitCode !== 0 ? result.stderr : undefined };
        }
        case "miz.git.diff": {
          const { cwd } = args as { cwd: string };
          const result = await this.gitService.diff(cwd);
          return { ok: result.exitCode === 0, data: { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, error: result.exitCode !== 0 ? result.stderr : undefined };
        }
        case "miz.git.log": {
          const { cwd } = args as { cwd: string };
          const result = await this.gitService.run("log", ["log", "--oneline", "-20"], cwd);
          return { ok: result.exitCode === 0, data: { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, error: result.exitCode !== 0 ? result.stderr : undefined };
        }
        case "miz.git.branch": {
          const { cwd } = args as { cwd: string };
          const result = await this.gitService.run("branch", ["branch"], cwd);
          return { ok: result.exitCode === 0, data: { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, error: result.exitCode !== 0 ? result.stderr : undefined };
        }
        // ---- Git write (approval-gated) ----
        case "miz.git.request_commit": {
          const { cwd, message, taskId, userId, sessionId } = args as {
            cwd: string;
            message: string;
            taskId: string;
            userId: string;
            sessionId: string;
          };
          const record = await this.approvalManager.createApproval({
            userId,
            sessionId,
            taskId,
            projectId: "default",
            agentSessionId: "mcp-session",
            policyVersion: "1.0",
            operation: "git.commit",
            target: cwd,
            arguments: ["-m", message],
            workingDirectory: cwd,
            purpose: `Commit changes: ${message}`,
            riskSummary: "Modifies Git history; requires explicit approval",
            ttlMs: 3600_000,
          });
          return { ok: true, data: { approvalId: record.id, nonce: record.nonce, decision: record.decision } };
        }
        case "miz.git.request_push": {
          const { cwd, remote, branch, taskId, userId, sessionId } = args as {
            cwd: string;
            remote: string;
            branch: string;
            taskId: string;
            userId: string;
            sessionId: string;
          };
          const record = await this.approvalManager.createApproval({
            userId,
            sessionId,
            taskId,
            projectId: "default",
            agentSessionId: "mcp-session",
            policyVersion: "1.0",
            operation: "git.push",
            target: `${remote}/${branch}`,
            arguments: [remote, branch],
            workingDirectory: cwd,
            purpose: `Push to ${remote}/${branch}`,
            riskSummary: "Modifies remote repository; requires explicit approval",
            ttlMs: 3600_000,
          });
          return { ok: true, data: { approvalId: record.id, nonce: record.nonce, decision: record.decision } };
        }
        case "miz.git.request_merge": {
          const { cwd, branch, taskId, userId, sessionId } = args as {
            cwd: string;
            branch: string;
            taskId: string;
            userId: string;
            sessionId: string;
          };
          const record = await this.approvalManager.createApproval({
            userId,
            sessionId,
            taskId,
            projectId: "default",
            agentSessionId: "mcp-session",
            policyVersion: "1.0",
            operation: "git.merge",
            target: branch,
            arguments: [branch],
            workingDirectory: cwd,
            purpose: `Merge branch: ${branch}`,
            riskSummary: "Modifies Git history; requires explicit approval",
            ttlMs: 3600_000,
          });
          return { ok: true, data: { approvalId: record.id, nonce: record.nonce, decision: record.decision } };
        }
        case "miz.git.execute": {
          const { approvalId, nonce, operation, cwd } = args as {
            approvalId: string;
            nonce: string;
            operation: "commit" | "push" | "merge";
            cwd: string;
          };
          const approval = this.approvalManager.getApproval(approvalId);
          if (!approval) return { ok: false, error: `Approval ${approvalId} not found` };

          const consumed = await this.approvalManager.consumeApproval(
            approvalId,
            nonce,
            {
              taskId: approval.taskId,
              projectId: approval.projectId,
              agentSessionId: approval.agentSessionId,
              operation: `git.${operation}`,
              target: approval.target,
              arguments: approval.arguments,
              workingDirectory: cwd,
              contentSha256: approval.contentSha256,
              expectedTargetState: approval.expectedTargetState,
              policyVersion: approval.policyVersion,
            },
          );
          if (!consumed.ok) return { ok: false, error: consumed.reason };

          const r = consumed.record;

          const gitArgs = [operation, ...(r.arguments as string[])];

          const result = await this.gitService.run(operation as any, gitArgs, cwd);
          return {
            ok: result.exitCode === 0,
            data: { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode },
            error: result.exitCode !== 0 ? result.stderr : undefined,
          };
        }
        default:
          return { ok: false, error: `Unknown tool: ${name}` };
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
