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
 * - Missing identity always fails closed. The MCP server wiring supplies a
 *   trusted host identity explicitly.
 * - Legacy "opencode" aliases resolve to Zinjira only when explicit
 *   configuration enables them (`allowLegacyOpencodeAlias: true`). By default
 *   they are rejected.
 * - Codex and Claude Code are valid MIZ Planner/Reviewer non-execution roles.
 *   Execution, delegation, fallback, resume, checkpoint, queue, plugin, and MCP
 *   execution are denied for them.
 * - DeepSeek Harness is an external execution delegate, not an MIZ execution
 *   agent and not a Planner/Reviewer role. Zinjira may invoke it through the
 *   `miz.dsh.*` MCP tools. The `deepseek-harness` identity itself is denied
 *   direct MIZ tool access, queue access, checkpoint access, and plugin access.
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
  /** Explicit opt-in for the legacy `opencode` host alias. Defaults to false. */
  readonly allowLegacyOpencodeAlias?: boolean;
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
});

/**
 * Legacy host/runtime aliases. OpenCode Desktop is the MIZ control center, and
 * its MIZ execution runtime resolves to Zinjira only when explicit
 * configuration enables legacy compatibility.
 */
const EXTERNAL_DELEGATE_AGENT_IDS: ReadonlySet<string> = new Set([
  "deepseek-harness",
  "deepseek harness",
  "deepseek_harness",
  "deepseek-harness-bridge",
  "dsh",
  "dsh-cli",
]);

const LEGACY_OPENCODE_ALIASES: Readonly<Record<string, true>> = Object.freeze({
  opencode: true,
  "opencode-agent": true,
});

export interface AgentPolicyOptions {
  /** Explicit opt-in for legacy `opencode` host aliases. Defaults to false. */
  readonly allowLegacyOpencodeAlias?: boolean;
}

function normalizeAgentKey(agentId: string): string {
  return agentId.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Resolve a raw agent identity to the canonical Zinjira identity.
 * Returns null for missing, empty, non-string, or unrecognized identities.
 * Never guesses or falls back to Zinjira.
 */
export function resolveCanonicalAgent(agentId: unknown, options?: AgentPolicyOptions): CanonicalAgent | null {
  if (typeof agentId !== "string") return null;
  const raw = agentId.trim();
  if (raw.length === 0 || raw.length > 128) return null;
  const key = normalizeAgentKey(raw);
  const isLegacyOpencodeAlias = LEGACY_OPENCODE_ALIASES[key] === true;
  if (isLegacyOpencodeAlias) {
    if (options?.allowLegacyOpencodeAlias !== true) return null;
  } else if (ZINJIRA_ALIASES[key] !== true) {
    return null;
  }
  const legacyAlias = key !== "zinjira";
  return {
    id: ZINJIRA_AGENT_ID,
    canonicalName: ZINJIRA_CANONICAL_NAME,
    legacyAlias,
  };
}

export type NonExecutionRole = "planner" | "reviewer";
export type NonExecutionRoleSummary = NonExecutionRole | "planner+reviewer" | "unknown";

export interface NonExecutionAgentProfile {
  readonly name: string;
  readonly roles: readonly NonExecutionRole[];
}

const PLANNER_AND_REVIEWER: readonly NonExecutionRole[] = Object.freeze(["planner", "reviewer"] as const);

const NON_EXECUTION_PROFILES: Readonly<Record<string, NonExecutionAgentProfile>> = Object.freeze({
  codex: { name: "Codex", roles: PLANNER_AND_REVIEWER },
  "codex-cli": { name: "Codex", roles: PLANNER_AND_REVIEWER },
  "codex cli": { name: "Codex", roles: PLANNER_AND_REVIEWER },
  claude: { name: "Claude Code", roles: PLANNER_AND_REVIEWER },
  "claude-code": { name: "Claude Code", roles: PLANNER_AND_REVIEWER },
  "claude code": { name: "Claude Code", roles: PLANNER_AND_REVIEWER },
  "claude code cli": { name: "Claude Code", roles: PLANNER_AND_REVIEWER },
});

/** Resolve an agent identity to its non-execution Planner/Reviewer profile. */
export function resolveNonExecutionProfile(agentId: unknown): NonExecutionAgentProfile | null {
  if (typeof agentId !== "string") return null;
  return NON_EXECUTION_PROFILES[normalizeAgentKey(agentId)] ?? null;
}

/** Return all non-execution roles for an agent. Empty when the agent is not a Planner/Reviewer role. */
export function describeNonExecutionRoles(agentId: unknown): readonly NonExecutionRole[] {
  return resolveNonExecutionProfile(agentId)?.roles ?? [];
}

/**
 * Resolve an agent identity to a non-execution MIZ role (planner/reviewer) for
 * diagnostics. These roles are never allowed to execute MIZ tasks.
 */
export function describeNonExecutionRole(agentId: unknown): NonExecutionRoleSummary {
  const roles = describeNonExecutionRoles(agentId);
  if (roles.length === 0) return "unknown";
  return roles.join("+") as NonExecutionRoleSummary;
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

  const canonical = resolveCanonicalAgent(rawAgentId, {
    allowLegacyOpencodeAlias: input.allowLegacyOpencodeAlias === true,
  });
  if (!canonical) {
    if (
      input.allowLegacyOpencodeAlias !== true &&
      LEGACY_OPENCODE_ALIASES[normalizeAgentKey(rawAgentId)] === true
    ) {
      return finalize(
        false,
        "AGENT_LEGACY_ALIAS_DISABLED",
        `Legacy agent alias "${rawAgentId}" is disabled; configure explicit legacy alias support or use ${ZINJIRA_CANONICAL_NAME}`,
        null,
      );
    }
    if (EXTERNAL_DELEGATE_AGENT_IDS.has(normalizeAgentKey(rawAgentId))) {
      return finalize(
        false,
        "AGENT_NOT_AUTHORIZED",
        "DeepSeek Harness is an external execution delegate invoked by Zinjira through miz.dsh.*; the deepseek-harness identity is not an authorized MIZ execution agent",
        null,
      );
    }
    const profile = resolveNonExecutionProfile(rawAgentId);
    if (profile) {
      return finalize(
        false,
        "AGENT_NOT_EXECUTOR_PLANNER_REVIEWER",
        `${profile.name} may only act as an optional MIZ planner or reviewer and cannot execute, delegate, or take over MIZ tasks`,
        null,
      );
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
