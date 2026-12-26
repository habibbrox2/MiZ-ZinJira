# MIZ Phase 2 Acceptance Matrix

Date: 2026-12-26
Baseline: 29 test files / 243 tests, `tsc --noEmit` pass.
After this change: see the final verification section in `docs/audits/PHASE2-COMPLETION-PLAN.md`.

| # | Criterion | Status | Source | Dedicated tests | Risk | Gap |
|---|---|---|---|---|---|---|
| 1 | Model Adapter Level 2 — JSON mode | Implemented | `src/model-adapters/level2.ts` | `tests/level2-adapter.test.ts` (5) | Low | None |
| 2 | Model Adapter Level 3 — `<MIZ_ACTION>` text protocol | Implemented | `src/model-adapters/level3.ts` | `tests/level3-adapter.test.ts` (4) | Low | Provider-wide deployment not proven |
| 3 | Tool Registry — schema + MCP integration | Partial | `src/tool-registry.ts` | `tests/tool-registry.test.ts` (8) | Medium | Production filesystem/terminal/browser MCP handler adapters not present |
| 4 | Universal Action Protocol across providers | Partial | `src/universal-action-protocol.ts` | none provider-wide | Medium | No provider matrix / audit logging deployment |
| 5 | Policy Engine — approval classes + tool policies | Implemented | `src/security/policy-engine.ts`, `policy-types.ts` | `tests/unit/security/*` (policy, sec-policy, security-regression) | Low | Tool-specific rules delegated to registry/broker by design |
| 6 | Argument Validator — schema/cache/batch/middleware | Implemented | `src/argument-validator.ts` | `tests/argument-validator.test.ts` (7) | Low | Cache stats placeholder only |
| 7 | Broker integration — approval lifecycle | Partial | `src/security/approval-manager.ts`, `broker-approval.ts`, `src/mcp/broker-integration.ts` | `tests/unit/security/approval-manager.test.ts` | Medium | No end-to-end MCP broker execution test |
| 8 | Agent integration — identity/delegation/fallback | Implemented (MCP boundary); Partial (plugin) | `src/agents/zinjira/agent-policy.ts`, `src/mcp/opencode-integration.ts` | `tests/unit/agents/zinjira/agent-policy.test.ts` (11), `tests/unit/mcp/localization-mcp.test.ts` (7) | Medium | Plugin has no identity guard; relies on OpenCode host + lease ownership |
| 9 | Verification integration + quality gate | Implemented | `src/verification/verification-engine.ts`, `src/localization/quality-gate.ts` | `tests/unit/verification/verification-engine.test.ts` (5), localization tests | Low | Direct `TaskManager` calls bypass MCP-boundary gate |
| 10 | Phase 1 regression compatibility | Verified | Existing suite | Full suite | Low | None observed |
| 11 | Queue / checkpoint / resume / FIFO preservation | Verified | `src/core/task-orchestration-store.ts` | Existing core + MCP tests | Low | None observed |
| 12 | Security and permission boundaries | Verified + extended | `src/security/*`, `src/localization/*` | Security tests + localization traversal/auth tests | Low | Host-native mode is not an OS boundary (pre-existing) |
| 13 | Documentation and acceptance evidence | Updated | This folder, `docs/architecture/`, `docs/plans/`, `CHANGELOG.md` | n/a | Low | Phase 2 formal sign-off still gated on #4 and #7 |

## Detailed gaps and smallest safe remediation

### Criterion 3 — MCP handler adapters
- Evidence: `MCPIntegration` registers handlers for `ApprovalClass` tools and enforces schema + authorization before invocation.
- Gap: no production handlers in `src/mcp/integrations/` for filesystem/terminal/browser.
- Remediation: add adapters only with broker approval wiring and separate tests. Do not execute commands without approval.

### Criterion 4 — Universal Action Protocol deployment
- Evidence: strict `parseToolResult`, `parseApprovalDecision`, `parseTaskComplete`, `validateProtocolMessage`; Level 3 adapter produces protocol actions.
- Gap: adapters for Level 1 and Level 2 have not been shown to emit/consume UAP v1.0 end-to-end, and no provider compatibility matrix test exists.
- Remediation: add a provider matrix test per model adapter and a protocol monitor/audit module.

### Criterion 7 — Broker end-to-end
- Evidence: `ApprovalManager.createApproval -> decideApproval -> consumeApproval` binding checks; `BrokerIntegration` gateway evaluation with correlation and protocol version checks.
- Gap: no single integration test runs MCP tool → approval request → human decision → atomic consume → execution.
- Remediation: add one focused integration test using a temp git repo and mocked approval.

### Criterion 8 — Plugin boundary
- Evidence: MCP tool dispatch rejects any explicit non-Zinjira `agentId`; default `opencode` maps to the legacy Zinjira alias.
- Gap: `.opencode/plugins/miz-task-orchestration.ts` does not inspect agent identity. It enforces project lease ownership and runs inside OpenCode.
- Remediation: if OpenCode exposes a stable agent identifier in plugin events, add `authorizeAgentExecution` there; otherwise keep the documented host-runtime assumption.

### Criterion 9 — Direct task manager calls
- Evidence: completion gate enforced in `OpencodeIntegration.callTool` for `miz.transition_task` (to `COMPLETED`) and `miz.queue.release` (outcome `completed`).
- Gap: callers that invoke `TaskManager.transitionTask` directly bypass the MCP gate.
- Remediation: inject an optional completion guard into `TaskManager`. Deferred to avoid changing existing constructor contracts and tests.

## Status legend

- Implemented: source behavior exists and dedicated tests prove it.
- Partial: core behavior exists but a named gap remains.
- Verified: confirmed by the full test suite / typecheck.
- Blocked: cannot be completed safely in scope.
