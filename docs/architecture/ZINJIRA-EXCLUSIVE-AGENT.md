# Zinjira Exclusive MIZ Execution Agent

## Policy

`MIZ_AGENT_POLICY = "ZINJIRA_ONLY"`

Zinjira is the single authorized MIZ execution agent. Other agents may stay registered in the broader environment, but MIZ must not dispatch work to them or accept their execution results.

## Identity

| Property | Value |
|---|---|
| Stable internal ID | `zinjira` |
| Canonical name | `Zinjira` |
| Policy constant | `ZINJIRA_ONLY` |
| Source | `src/agents/zinjira/agent-policy.ts` |

Documented aliases: `zinjira`, `made-in-zinjira`, `made_in_zinjira`, `made in zinjira`, `miz`, `miz-agent`, `miz_agent`, `miz plugin/agent`.

Legacy host aliases `opencode` and `opencode-agent` are disabled by default. Enable them only with explicit configuration (`allowLegacyOpencodeAlias: true` on `OpencodeIntegration`, or `MIZ_ALLOW_LEGACY_OPENCODE_ALIAS=true` for the MCP server). When enabled, they resolve to Zinjira and never create a second execution agent.

Unknown, empty, missing, or spoofed identities fail closed. A missing `agentId` uses only the trusted host identity passed explicitly by the MCP server wiring (`trustedHostAgentId`, configured from `MIZ_MCP_HOST_AGENT_ID` with a default of `zinjira`). Without that wiring, a missing identity is denied.

## Non-execution roles

- `codex` / `codex-cli` → optional Planner or Reviewer. Denied execution, delegation, fallback, orchestration, queue, resume, checkpoint, MCP, and plugin actions (`AGENT_NOT_EXECUTOR_PLANNER_REVIEWER`).
- `claude` / `claude-code` → optional Reviewer or Planner. Same denial (`AGENT_NOT_EXECUTOR_PLANNER_REVIEWER`).
- `deepseek-harness` / `deepseek harness` / `dsh` / `dsh-cli` → external execution delegate. Direct MIZ access is denied (`AGENT_NOT_AUTHORIZED`); Zinjira may invoke it through `miz.dsh.*`.
- Codex and Claude adapters accept an optional `role` of `planner` or `reviewer`. Codex defaults to `planner`; Claude defaults to `reviewer`. The role is passed to the child process through `MADE_IN_ZINJIRA_AGENT_ROLE` and `SPECWEFT_AGENT_ROLE`.
- The existing DeepSeek Harness bridge and `miz.dsh.*` MCP tools are unchanged. They remain authorized through the Zinjira MCP guard and are not a second MIZ execution agent.

## Authorization guard

```ts
import { authorizeAgentExecution } from "./src/agents/zinjira/agent-policy.js";

const decision = authorizeAgentExecution({
  projectId,
  taskId,
  agentId,
  action, // execute | delegate | fallback | orchestrate | mcp | plugin | queue | resume | checkpoint | task_complete
  correlationId,
}, auditSink);

if (!decision.allowed) {
  // fail closed
}
```

Rules:
- Resolve canonical identity through the fixed alias map.
- Reject unauthorized execution, delegation, fallback, and orchestration.
- Log a metadata-only decision (`agent.authorization.decided`) with project/task correlation IDs.
- An audit sink failure never flips a decision.
- Preserve existing approval and permission checks; this guard is additive.

## Enforcement points

| Boundary | Enforcement |
|---|---|
| MCP tool dispatch (`OpencodeIntegration.callTool`) | Every tool call calls `authorizeAgentExecution` first. A missing `agentId` uses only the trusted host identity set by the MCP server wiring; if none is set, the call fails closed. Explicit non-Zinjira agents and disabled legacy aliases are rejected. |
| MCP server wiring (`src/mcp/server.ts`) | Supplies `trustedHostAgentId` explicitly. Legacy `opencode` alias support requires `MIZ_ALLOW_LEGACY_OPENCODE_ALIAS=true`. |
| Queue / checkpoint / resume tools | Pass through the same MCP authorization before execution. Existing lease, fencing-token, and checkpoint ownership checks remain in force. |
| Recovery and retry | Existing code never reassigns a task to another agent. A failed Zinjira execution pauses; it does not fall back to another agent. |
| OpenCode plugin (`.opencode/plugins/miz-task-orchestration.ts`) | Calls `authorizeAgentExecution` in the context and write-permission hooks. Reads identity from `event.agentId`, `event.agentID`, `event.agent`, `event.agent.id`, `event.agent.name`, or optional `MIZ_PLUGIN_AGENT_ID`. Missing or non-Zinjira identity removes write tools, blocks lease claims, and denies mutating actions. Lease and checkpoint checks remain in force. |
| Direct `TaskManager` completion | `TaskManager.transitionTask` accepts an optional fail-closed `completionGuard` and runs it before lock release or persistence of `COMPLETED`. The MCP server wiring injects the shared localization completion guard. |

## Recovery behavior

- Task ownership and checkpoints remain session/lease bound.
- Resume keeps the same owner session and fencing token.
- Retries stay on the same session/agent.
- FIFO ordering and duplicate prevention are unchanged.
- Manual recovery still requires the existing owner/approval checks.

## Limitations and residual risk

- Host-native execution is not an OS security boundary. Native agent tools can bypass MIZ workflows; existing security documentation already states this.
- The plugin identity guard depends on the host event carrying an agent label or on `MIZ_PLUGIN_AGENT_ID` being set to Zinjira. Missing identity fails closed.
- Direct `TaskManager` callers must configure a `completionGuard` to enforce the localization gate; the MCP server wiring does this.

## Tests

- `tests/unit/agents/zinjira/agent-policy.test.ts` (13 tests): canonical execution, aliases, legacy `opencode` alias gate, Codex/Claude Planner+Reviewer rejection, DeepSeek Harness external-delegate rejection, spoofing, missing identity, audit metadata, failing audit sink, case normalization.
- `tests/unit/mcp/localization-mcp.test.ts` (13 tests): MCP allow/deny, trusted host identity, missing-identity fail closed, legacy alias only with explicit configuration, blocked non-Zinjira callers, direct `TaskManager` localization guard.
- `tests/integration/opencode-plugin-orchestration.test.ts` (5 tests): plugin identity fail-closed for Codex, Claude, and missing identities; lease and checkpoint behavior preserved.

## Rollback

1. For legacy callers, set `MIZ_ALLOW_LEGACY_OPENCODE_ALIAS=true` or pass `allowLegacyOpencodeAlias: true`. Normal callers must send `agentId` or run through the MCP server wiring that sets `trustedHostAgentId`.
2. To revert the policy module, remove the `authorizeAgentExecution` call in `OpencodeIntegration.callTool` and delete `src/agents/zinjira/agent-policy.ts`.
3. No existing agent registration, provider, credential, or OpenCode global configuration is changed by this migration.
4. No task, checkpoint, or queue data is migrated or deleted.
