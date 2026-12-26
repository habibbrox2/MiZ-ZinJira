# Zinjira Migration Plan

Date: 2026-12-26

## Previous state

- `src/agents/base.ts` defined `AgentKind = "opencode" | "codex" | "claude"`.
- No centralized execution authorization existed.
- `MCPIntegration.invoke` accepted any agent kind with a trusted authorization gate.
- `OpencodeIntegration.callTool` did not check agent identity.
- "Zinjira" existed as branding/legacy tool prefix only.

## Migration approach

Non-destructive migration. Existing agent adapters, providers, credentials, and OpenCode configuration are kept. MIZ execution now resolves through one canonical identity.

1. Add `src/agents/zinjira/agent-policy.ts` with:
   - `MIZ_AGENT_POLICY = "ZINJIRA_ONLY"`
   - canonical ID `zinjira`, canonical name `Zinjira`
   - fixed alias map including legacy `opencode`
   - `authorizeAgentExecution`, `resolveCanonicalAgent`, `isAgentAuthorized`
   - metadata-only audit hook
2. Enforce the guard at the MCP boundary for every tool call.
3. Keep existing queue/checkpoint/resume/lease/fencing behavior unchanged.
4. Keep Codex/Claude adapters for their planner/reviewer roles; deny them execution.

## Compatibility notes

- Existing callers that omit `agentId` are treated as the legacy `opencode` alias → Zinjira. This preserves current tests and plugin behavior.
- Explicit `codex`, `claude`, unknown, empty, or spoofed identities are rejected.
- No global OpenCode configuration is changed.
- No other project is affected.

## Tests

- `tests/unit/agents/zinjira/agent-policy.test.ts`
- `tests/unit/mcp/localization-mcp.test.ts`
- Full regression suite.

## Rollback

1. Remove the `authorizeAgentExecution` block at the top of `OpencodeIntegration.callTool`.
2. Delete `src/agents/zinjira/agent-policy.ts` and its test.
3. Remove Zinjira references from docs/changelog if needed.
4. Existing agents, queue state, checkpoints, and approvals are untouched; no data migration occurred.
