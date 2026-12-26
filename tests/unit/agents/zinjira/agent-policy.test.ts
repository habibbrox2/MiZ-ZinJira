/**
 * Unit tests for the Zinjira exclusive-agent authorization policy.
 */

import { describe, it, expect, vi } from "vitest";
import {
  MIZ_AGENT_POLICY,
  ZINJIRA_AGENT_ID,
  ZINJIRA_CANONICAL_NAME,
  authorizeAgentExecution,
  resolveCanonicalAgent,
  isAgentAuthorized,
  describeNonExecutionRole,
  describeNonExecutionRoles,
  resolveNonExecutionProfile,
  type AuthorizationAuditEntry,
} from "../../../../src/agents/zinjira/agent-policy.js";

const base = { projectId: "proj_1", taskId: "task_1" };

describe("Zinjira exclusive-agent policy", () => {
  it("declares the ZINJIRA_ONLY policy and canonical identity", () => {
    expect(MIZ_AGENT_POLICY).toBe("ZINJIRA_ONLY");
    expect(ZINJIRA_AGENT_ID).toBe("zinjira");
    expect(ZINJIRA_CANONICAL_NAME).toBe("Zinjira");
  });

  it("authorizes the canonical Zinjira identity for every MIZ execution action", () => {
    for (const action of ["execute", "delegate", "fallback", "orchestrate", "mcp", "plugin", "queue", "resume", "checkpoint", "task_complete"] as const) {
      const decision = authorizeAgentExecution({ ...base, agentId: "zinjira", action });
      expect(decision.allowed).toBe(true);
      expect(decision.ruleId).toBe("ZINJIRA_AUTHORIZED");
      expect(decision.canonicalAgent?.id).toBe("zinjira");
      expect(decision.canonicalAgent?.legacyAlias).toBe(false);
    }
  });

  it("accepts documented aliases and marks them as legacy", () => {
    for (const alias of ["made-in-zinjira", "MIZ", "Zinjira"]) {
      const decision = authorizeAgentExecution({ ...base, agentId: alias, action: "execute" });
      expect(decision.allowed).toBe(true);
      expect(decision.canonicalAgent?.id).toBe("zinjira");
    }
    expect(resolveCanonicalAgent("made-in-zinjira")?.legacyAlias).toBe(true);
    expect(resolveCanonicalAgent("zinjira")?.legacyAlias).toBe(false);
  });

  it("rejects the legacy opencode alias unless explicit legacy support is enabled", () => {
    for (const agentId of ["opencode", "opencode-agent"]) {
      const denied = authorizeAgentExecution({ ...base, agentId, action: "mcp" });
      expect(denied.allowed).toBe(false);
      expect(denied.ruleId).toBe("AGENT_LEGACY_ALIAS_DISABLED");
      expect(resolveCanonicalAgent(agentId)).toBeNull();

      const allowed = authorizeAgentExecution({
        ...base, agentId, action: "mcp", allowLegacyOpencodeAlias: true,
      });
      expect(allowed.allowed).toBe(true);
      expect(allowed.canonicalAgent?.id).toBe("zinjira");
      expect(allowed.canonicalAgent?.legacyAlias).toBe(true);
      expect(resolveCanonicalAgent(agentId, { allowLegacyOpencodeAlias: true })?.legacyAlias).toBe(true);
    }
  });

  it("rejects Codex as a Planner/Reviewer role that cannot execute or take over MIZ tasks", () => {
    for (const action of ["execute", "delegate", "fallback", "orchestrate", "mcp", "queue", "resume"] as const) {
      const decision = authorizeAgentExecution({ ...base, agentId: "codex", action });
      expect(decision.allowed).toBe(false);
      expect(decision.ruleId).toBe("AGENT_NOT_EXECUTOR_PLANNER_REVIEWER");
    }
    expect(describeNonExecutionRole("codex")).toBe("planner+reviewer");
    expect(describeNonExecutionRoles("codex-cli")).toEqual(["planner", "reviewer"]);
  });

  it("rejects Claude Code as a Planner/Reviewer role that cannot execute or take over MIZ tasks", () => {
    for (const action of ["execute", "delegate", "fallback", "orchestrate", "mcp", "queue", "resume"] as const) {
      const decision = authorizeAgentExecution({ ...base, agentId: "claude", action });
      expect(decision.allowed).toBe(false);
      expect(decision.ruleId).toBe("AGENT_NOT_EXECUTOR_PLANNER_REVIEWER");
    }
    expect(describeNonExecutionRole("claude-code")).toBe("planner+reviewer");
    expect(describeNonExecutionRoles("claude code")).toEqual(["planner", "reviewer"]);
  });

  it("rejects the DeepSeek Harness identity as an external execution delegate, not an MIZ execution agent or Planner/Reviewer role", () => {
    for (const agentId of ["deepseek-harness", "deepseek harness", "deepseek_harness", "dsh", "dsh-cli"]) {
      for (const action of ["execute", "delegate", "fallback", "orchestrate", "mcp", "queue", "resume"] as const) {
        const decision = authorizeAgentExecution({ ...base, agentId, action });
        expect(decision.allowed).toBe(false);
        expect(decision.ruleId).toBe("AGENT_NOT_AUTHORIZED");
      }
      expect(resolveCanonicalAgent(agentId)).toBeNull();
      expect(resolveNonExecutionProfile(agentId)).toBeNull();
    }
    expect(describeNonExecutionRole("deepseek-harness")).toBe("unknown");
    expect(describeNonExecutionRoles("dsh")).toEqual([]);
  });

  it("rejects unknown agents and alias spoofing", () => {
    for (const agentId of ["z1njira", "zinjira-admin", "zinjira2", "admin", "zinjira-agent", "child-agent", "Zinjira / codex"]) {
      const decision = authorizeAgentExecution({ ...base, agentId, action: "execute" });
      expect(decision.allowed).toBe(false);
      expect(decision.ruleId).toBe("AGENT_NOT_AUTHORIZED");
    }
  });

  it("fails closed when the agent identity is missing, empty, or not a string", () => {
    for (const agentId of [undefined, null, "", "   ", 42 as unknown as string, {} as unknown as string]) {
      const decision = authorizeAgentExecution({ ...base, agentId, action: "execute" });
      expect(decision.allowed).toBe(false);
      expect(decision.ruleId).toBe("AGENT_IDENTITY_MISSING");
      expect(decision.canonicalAgent).toBeNull();
    }
  });

  it("rejects an identity that resolves to a different canonical id", () => {
    // Defensive: resolveCanonicalAgent only ever returns Zinjira.
    expect(resolveCanonicalAgent("zinjira")?.id).toBe(ZINJIRA_AGENT_ID);
    expect(isAgentAuthorized({ ...base, agentId: "codex", action: "queue" })).toBe(false);
  });

  it("logs authorization decisions with project/task correlation and no secrets", () => {
    const entries: AuthorizationAuditEntry[] = [];
    const sink = vi.fn((entry: AuthorizationAuditEntry) => entries.push(entry));

    authorizeAgentExecution(
      { ...base, agentId: "codex", action: "fallback", correlationId: "corr-123" },
      sink,
    );
    authorizeAgentExecution({ ...base, agentId: "zinjira", action: "execute", correlationId: "corr-456" }, sink);

    expect(sink).toHaveBeenCalledTimes(2);
    expect(entries[0]).toMatchObject({
      event: "agent.authorization.decided",
      allowed: false,
      ruleId: "AGENT_NOT_EXECUTOR_PLANNER_REVIEWER",
      projectId: "proj_1",
      taskId: "task_1",
      agentId: "codex",
      canonicalAgentId: null,
      correlationId: "corr-123",
      action: "fallback",
    });
    expect(entries[1]).toMatchObject({
      allowed: true,
      ruleId: "ZINJIRA_AUTHORIZED",
      canonicalAgentId: "zinjira",
      correlationId: "corr-456",
    });
    // Only metadata is logged.
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("prompt");
  });

  it("does not let a failing audit sink flip a decision", () => {
    const deny = authorizeAgentExecution(
      { ...base, agentId: "claude", action: "execute" },
      () => { throw new Error("audit storage unavailable"); },
    );
    expect(deny.allowed).toBe(false);

    const allow = authorizeAgentExecution(
      { ...base, agentId: "zinjira", action: "execute" },
      () => { throw new Error("audit storage unavailable"); },
    );
    expect(allow.allowed).toBe(true);
  });

  it("normalizes whitespace and case without widening aliases", () => {
    expect(authorizeAgentExecution({ ...base, agentId: "  ZINJIRA  ", action: "execute" }).allowed).toBe(true);
    expect(authorizeAgentExecution({ ...base, agentId: "Zinjira Agent", action: "execute" }).allowed).toBe(false);
  });
});
