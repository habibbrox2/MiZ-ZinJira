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

Documented aliases: `zinjira`, `made-in-zinjira`, `made_in_zinjira`, `made in zinjira`, `miz`, `miz-agent`, `miz_agent`, `miz plugin/agent`, `opencode`, `opencode-agent`.

`opencode` is a backward-compatible host alias. OpenCode Desktop is the MIZ control center, and its MIZ execution runtime resolves to Zinjira. The alias never creates a second execution agent.

Unknown, empty, missing, or spoofed identities fail closed.

## Non-execution roles

- `codex` / `codex-cli` → optional Planner only. Denied execution, delegation, fallback, orchestration, queue, resume, checkpoint, MCP, and plugin actions (`AGENT_NOT_EXECUTOR_PLANNER`).
- `claude` / `claude-code` → optional Reviewer only. Same denial (`AGENT_NOT_EXECUTOR_REVIEWER`).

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
| MCP tool dispatch (`OpencodeIntegration.callTool`) | Every tool call calls `authorizeAgentExecution` first. Missing `agentId` defaults to the legacy OpenCode alias. Explicit non-Zinjira agents are rejected. |
| Queue / checkpoint / resume tools | Pass through the same MCP authorization before execution. Existing lease, fencing-token, and checkpoint ownership checks remain in force. |
| Recovery and retry | Existing code never reassigns a task to another agent. A failed Zinjira execution pauses; it does not fall back to another agent. |
| OpenCode plugin | Enforces project lease ownership and checkpoint acknowledgement. It does not perform its own identity check; it runs inside the Zinjira execution host. |

## Recovery behavior

- Task ownership and checkpoints remain session/lease bound.
- Resume keeps the same owner session and fencing token.
- Retries stay on the same session/agent.
- FIFO ordering and duplicate prevention are unchanged.
- Manual recovery still requires the existing owner/approval checks.

## Limitations and residual risk

- Host-native execution is not an OS security boundary. Native agent tools can bypass MIZ workflows; existing security documentation already states this.
- If OpenCode later exposes a stable agent identifier in plugin events, add `authorizeAgentExecution` at the plugin boundary as well.
- Direct internal `TaskManager` calls do not pass through the MCP guard.

## Tests

- `tests/unit/agents/zinjira/agent-policy.test.ts` (11 tests): canonical execution, aliases, Codex/Claude rejection, spoofing, missing identity, audit metadata, failing audit sink, case normalization.
- `tests/unit/mcp/localization-mcp.test.ts` (7 tests): MCP allow/deny, legacy alias, blocked non-Zinjira callers.

## Rollback

1. Callers can stop passing an explicit `agentId`; the MCP default remains OpenCode → Zinjira.
2. To revert the policy module, remove the `authorizeAgentExecution` call in `OpencodeIntegration.callTool` and delete `src/agents/zinjira/agent-policy.ts`.
3. No existing agent registration, provider, credential, or OpenCode global configuration is changed by this migration.
4. No task, checkpoint, or queue data is migrated or deleted.
