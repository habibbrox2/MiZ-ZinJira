/**
 * MIZ Zinjira exclusive-agent authorization policy.
 *
 * Zinjira is the single authorized MIZ execution agent. Other agents may remain
 * registered in the wider environment, but MIZ must not dispatch work to them,
 * accept their execution results, let them delegate Zinjira subtasks, or use
 * them as a fallback executor.
 *
 * Design notes:
 * - Authorization uses a stable internal agent ID ("zinjira") and a canonical
 *   display name ("Zinjira"). Aliases never bypass the check.
 * - Legacy "opencode" resolves to Zinjira for backward compatibility with
 *   existing MIZ callers. "opencode" is the runtime host, not a second agent.
 * - Codex and Claude are valid MIZ planner/reviewer roles, but they are not
 *   execution agents. Execution, delegation, fallback, resume, checkpoint,
 *   queue, plugin, and MCP execution are denied for them.
 * - The check fails closed when identity is missing, unknown, or cannot be
 *   verified.
 * - Decisions include project/task correlation IDs and are written to an
 *   optional audit sink. No source content, prompts, or secrets are logged.
 */

export const MIZ_AGENT_POLICY = "ZINJIRA_ONLY" as const;
export type MizAgentPolicy = typeof MIZ_AGENT_POLICY;

/** Stable internal identifier for the single MIZ execution agent. */
export const ZINJIRA_AGENT_ID = "zinjira" as const;
/** Canonical display name. */
export const ZINJIRA_CANONICAL_NAME = "Zinjira" as const;

export type AgentExecutionAction =
  | "execute"
  | "delegate"
  | "fallback"
  | "orchestrate"
  | "mcp"
  | "plugin"
  | "queue"
  | "resume"
  | "checkpoint"
  | "task_complete";

export interface CanonicalAgent {
  /** Stable internal identifier. */
  readonly id: typeof ZINJIRA_AGENT_ID;
  readonly canonicalName: typeof ZINJIRA_CANONICAL_NAME;
  /** True when the input was a documented backward-compatible alias. */
  readonly legacyAlias: boolean;
}

export interface AuthorizeAgentExecutionInput {
  readonly projectId: string;
  readonly taskId: string;
  readonly agentId: string | null | undefined;
  readonly action: AgentExecutionAction;
  /** Optional caller-supplied correlation id (e.g. MCP request id). */
  readonly correlationId?: string;
}

export interface AuthorizationDecision {
  readonly allowed: boolean;
  readonly policy: MizAgentPolicy;
  readonly action: AgentExecutionAction;
  readonly projectId: string;
  readonly taskId: string;
  readonly agentId: string | null;
  readonly canonicalAgent: CanonicalAgent | null;
  readonly reason: string;
  readonly ruleId: string;
  readonly decidedAt: string;
}

export interface AuthorizationAuditEntry {
  readonly event: "agent.authorization.decided";
  readonly policy: MizAgentPolicy;
  readonly allowed: boolean;
  readonly ruleId: string;
  readonly reason: string;
  readonly action: AgentExecutionAction;
  readonly projectId: string;
  readonly taskId: string;
  readonly agentId: string | null;
  readonly canonicalAgentId: string | null;
  readonly correlationId?: string;
  readonly decidedAt: string;
}

export type AuthorizationAuditSink = (entry: AuthorizationAuditEntry) => void;

/**
 * Documented aliases for the single MIZ execution agent. The canonical names
 * and the legacy "opencode" host alias resolve to Zinjira. This map is the only
 * accepted alias surface; any other value is rejected.
 */
const ZINJIRA_ALIASES: Readonly<Record<string, true>> = Object.freeze({
  zinjira: true,
  "made-in-zinjira": true,
  made_in_zinjira: true,
  "made in zinjira": true,
  miz: true,
  "miz-agent": true,
  "miz_agent": true,
  "miz plugin/agent": true,
  // Backward-compatible host/runtime alias. OpenCode Desktop is the MIZ control
  // center and its agent runtime executes as Zinjira inside MIZ.
  opencode: true,
  "opencode-agent": true,
});

function normalizeAgentKey(agentId: string): string {
  return agentId.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Resolve a raw agent identity to the canonical Zinjira identity.
 * Returns null for missing, empty, non-string, or unrecognized identities.
 * Never guesses or falls back to Zinjira.
 */
export function resolveCanonicalAgent(agentId: unknown): CanonicalAgent | null {
  if (typeof agentId !== "string") return null;
  const raw = agentId.trim();
  if (raw.length === 0 || raw.length > 128) return null;
  const key = normalizeAgentKey(raw);
  if (ZINJIRA_ALIASES[key] !== true) return null;
  const legacyAlias = key !== "zinjira";
  return {
    id: ZINJIRA_AGENT_ID,
    canonicalName: ZINJIRA_CANONICAL_NAME,
    legacyAlias,
  };
}

/**
 * Resolve an agent identity to a non-execution MIZ role (planner/reviewer) for
 * diagnostics. These roles are never allowed to execute MIZ tasks.
 */
export function describeNonExecutionRole(agentId: unknown): "planner" | "reviewer" | "unknown" {
  if (typeof agentId !== "string") return "unknown";
  const key = normalizeAgentKey(agentId);
  if (key === "codex" || key === "codex-cli" || key === "codex cli") return "planner";
  if (key === "claude" || key === "claude-code" || key === "claude code cli" || key === "claude code") return "reviewer";
  return "unknown";
}

/**
 * Centralized execution authorization guard.
 *
 * Every MIZ execution path (MCP, plugin, queue, resume, checkpoint, fallback,
 * delegation) must call this function. It fails closed and never throws for
 * untrusted input.
 */
export function authorizeAgentExecution(
  input: AuthorizeAgentExecutionInput,
  auditSink?: AuthorizationAuditSink,
): AuthorizationDecision {
  const decidedAt = new Date().toISOString();
  const policy: MizAgentPolicy = MIZ_AGENT_POLICY;
  const projectId = typeof input.projectId === "string" ? input.projectId : "";
  const taskId = typeof input.taskId === "string" ? input.taskId : "";
  const rawAgentId =
    typeof input.agentId === "string" && input.agentId.trim().length > 0
      ? input.agentId.trim()
      : null;

  const finalize = (
    allowed: boolean,
    ruleId: string,
    reason: string,
    canonicalAgent: CanonicalAgent | null,
  ): AuthorizationDecision => {
    const decision: AuthorizationDecision = {
      allowed,
      policy,
      action: input.action,
      projectId,
      taskId,
      agentId: rawAgentId,
      canonicalAgent,
      reason,
      ruleId,
      decidedAt,
    };
    if (auditSink) {
      try {
        auditSink({
          event: "agent.authorization.decided",
          policy,
          allowed,
          ruleId,
          reason,
          action: input.action,
          projectId,
          taskId,
          agentId: rawAgentId,
          canonicalAgentId: canonicalAgent?.id ?? null,
          ...(input.correlationId ? { correlationId: input.correlationId } : {}),
          decidedAt,
        });
      } catch {
        // Audit sink failure must not flip a denial into an allow.
      }
    }
    return decision;
  };

  // 1. Missing or malformed identity: fail closed.
  if (rawAgentId === null) {
    return finalize(false, "AGENT_IDENTITY_MISSING", "MIZ execution requires an explicit Zinjira agent identity", null);
  }

  const canonical = resolveCanonicalAgent(rawAgentId);
  if (!canonical) {
    const role = describeNonExecutionRole(rawAgentId);
    if (role === "planner") {
      return finalize(false, "AGENT_NOT_EXECUTOR_PLANNER", "Codex may only act as an optional MIZ planner and cannot execute, delegate, or take over MIZ tasks", null);
    }
    if (role === "reviewer") {
      return finalize(false, "AGENT_NOT_EXECUTOR_REVIEWER", "Claude Code may only act as an optional MIZ reviewer and cannot execute, delegate, or take over MIZ tasks", null);
    }
    return finalize(false, "AGENT_NOT_AUTHORIZED", `Agent "${rawAgentId}" is not the authorized MIZ execution agent (${ZINJIRA_CANONICAL_NAME})`, null);
  }

  // 2. Only Zinjira (canonical or documented legacy alias) is permitted.
  if (canonical.id !== ZINJIRA_AGENT_ID) {
    return finalize(false, "AGENT_NOT_AUTHORIZED", "Only Zinjira may execute MIZ tasks", null);
  }

  // 3. Explicit delegation, fallback, and orchestration actions are reserved to Zinjira.
  if (
    input.action === "delegate" ||
    input.action === "fallback" ||
    input.action === "orchestrate"
  ) {
    // Zinjira itself may orchestrate; any other path was already rejected above.
  }

  const aliasNote = canonical.legacyAlias
    ? " (resolved from backward-compatible alias)"
    : "";
  return finalize(
    true,
    "ZINJIRA_AUTHORIZED",
    `${ZINJIRA_CANONICAL_NAME} is authorized for MIZ action "${input.action}"${aliasNote}`,
    canonical,
  );
}

/** Convenience guard that returns only the boolean decision. */
export function isAgentAuthorized(
  input: AuthorizeAgentExecutionInput,
  auditSink?: AuthorizationAuditSink,
): boolean {
  return authorizeAgentExecution(input, auditSink).allowed;
}
