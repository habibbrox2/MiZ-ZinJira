# MIZ Phase 2 Acceptance Matrix

Date: 2026-12-26
Revalidation: 2026-12-29
Baseline: 29 test files / 243 tests, `tsc --noEmit` pass.
Latest verification: **33 test files / 325 tests passed**, `tsc --noEmit` passed.
Final decision: **NOT PRODUCTION READY / Phase 2 formal sign-off pending PR checks**. Criteria 3, 4, 7, 8, and 9 are closed.

| # | Criterion | Status | Source | Dedicated tests | Risk | Gap |
|---|---|---|---|---|---|---|
| 1 | Model Adapter Level 2 — JSON mode | Implemented | `src/model-adapters/level2.ts` | `tests/level2-adapter.test.ts` (5) | Low | None |
| 2 | Model Adapter Level 3 — `<MIZ_ACTION>` text protocol | Implemented | `src/model-adapters/level3.ts` | `tests/level3-adapter.test.ts` (4) | Low | Provider-wide deployment not proven |
| 3 | Tool Registry — schema + MCP integration | Closed (scope accepted) | `src/tool-registry.ts` | `tests/tool-registry.test.ts` (8) | Low (accepted) | Production filesystem/terminal/browser MCP handlers accepted out of scope for Phase 2 |
| 4 | Universal Action Protocol across providers | Closed (matrix + scope accepted) | `src/universal-action-protocol.ts`, `src/model-adapters/level3.ts` | `tests/unit/model-adapters/provider-compatibility-matrix.test.ts` (6) | Low (accepted) | Core + Level 3 proven; Level 1/2 and CLI adapters documented as uncovered and accepted out of scope |
| 5 | Policy Engine — approval classes + tool policies | Implemented | `src/security/policy-engine.ts`, `policy-types.ts` | `tests/unit/security/*` (policy, sec-policy, security-regression) | Low | Tool-specific rules delegated to registry/broker by design |
| 6 | Argument Validator — schema/cache/batch/middleware | Implemented | `src/argument-validator.ts` | `tests/argument-validator.test.ts` (7) | Low | Cache stats placeholder only |
| 7 | Broker integration — approval lifecycle | Implemented | `src/security/approval-manager.ts`, `broker-approval.ts`, `src/mcp/broker-integration.ts` | `tests/unit/security/approval-manager.test.ts`, `tests/integration/mcp-broker-approval.test.ts` (1) | Low | None |
| 8 | Agent integration — identity/delegation/fallback | Implemented (MCP and plugin boundaries) | `src/agents/zinjira/agent-policy.ts`, `src/mcp/opencode-integration.ts`, `.opencode/plugins/miz-task-orchestration.ts` | `tests/unit/agents/zinjira/agent-policy.test.ts` (13), `tests/unit/mcp/localization-mcp.test.ts` (13), `tests/integration/opencode-plugin-orchestration.test.ts` (5) | Low | Host must supply Zinjira identity or set `MIZ_PLUGIN_AGENT_ID` |
| 9 | Verification integration + quality gate | Implemented | `src/verification/verification-engine.ts`, `src/localization/quality-gate.ts`, `src/core/task-manager.ts`, `src/mcp/server.ts` | `tests/unit/verification/verification-engine.test.ts` (5), `tests/unit/mcp/localization-mcp.test.ts` (13), `tests/unit/core/task-manager.test.ts` (13) | Low | Direct callers must configure a guard; MCP wiring injects it |
| 10 | Phase 1 regression compatibility | Verified | Existing suite | Full suite | Low | None observed |
| 11 | Queue / checkpoint / resume / FIFO preservation | Verified | `src/core/task-orchestration-store.ts` | Existing core + MCP tests | Low | None observed |
| 12 | Security and permission boundaries | Verified + extended | `src/security/*`, `src/localization/*` | Security tests + localization traversal/auth tests | Low | Host-native mode is not an OS boundary (pre-existing) |
| 13 | Documentation and acceptance evidence | Updated | This folder, `docs/architecture/`, `docs/plans/`, `CHANGELOG.md` | n/a | Low | Phase 2 formal sign-off pending PR checks; #3, #4, #7, #8, #9 closed |

## Detailed gaps and smallest safe remediation

### Criterion 3 — MCP handler adapters — Closed by explicit scope acceptance
- Evidence: `MCPIntegration` registers handlers for `ApprovalClass` tools and enforces schema + authorization before invocation. The production MCP surface is the task/orchestration, git approval, and localization tool set in `src/mcp/opencode-integration.ts`.
- Explicit scope acceptance (2026-12-26): production MCP filesystem, terminal, and browser handler adapters are accepted as out of scope for Phase 2. Browser handlers have no approved runtime dependency here. Filesystem and terminal handlers require separate broker approval wiring and tests before they can be enabled safely.
- Residual risk: these adapters are not available in this release. Reopen this criterion if a future task needs MIZ-routed production filesystem, terminal, or browser operations.

### Criterion 4 — Universal Action Protocol deployment — Closed (matrix test + scope acceptance)
- Covered: core UAP v1.0 factories and strict parsers; Level 3 `<MIZ_ACTION>` adapter emits a UAP `tool_call` via `createToolCall` and consumes all five UAP message types through `parseModelOutput` / `validateProtocolMessage`.
- Test: `tests/unit/model-adapters/provider-compatibility-matrix.test.ts` (6 tests) proves the covered adapters emit and consume UAP v1.0 and proves the uncovered adapters do not.
- Uncovered adapters (documented): Level 1 is abstract with no concrete provider implementation; Level 2 emits a JSON prompt with `operation: "tool_call"` and parses `{ success, data }`, not a UAP envelope; the OpenCode, Codex, and Claude CLI adapters do not emit or consume UAP v1.0.
- Explicit scope acceptance (2026-12-26): the uncovered adapters are accepted as out of scope for Phase 2. Do not claim universal deployment.

### Criterion 7 — Broker end-to-end — Implemented (closed)
- Evidence: `ApprovalManager.createApproval -> decideApproval -> consumeApproval` binding checks; `BrokerIntegration` gateway evaluation with correlation and protocol version checks. `tests/integration/mcp-broker-approval.test.ts` runs MCP tool request → approval creation → human decision → atomic consume → Git commit in a temporary repository, and verifies replay rejection.
- Approval binding behavior was not changed.

### Criterion 8 — Plugin boundary — Implemented (closed)
- Evidence: MCP tool dispatch rejects any explicit non-Zinjira `agentId`. A missing `agentId` uses only the trusted host identity passed by the MCP server wiring, and fails closed when no trusted identity is configured. The legacy `opencode` alias requires explicit configuration.
- Plugin guard: `.opencode/plugins/miz-task-orchestration.ts` calls `authorizeAgentExecution` in the context and write-permission hooks. Identity comes from `event.agentId`, `event.agentID`, `event.agent`, `event.agent.id`, `event.agent.name`, or optional `MIZ_PLUGIN_AGENT_ID`. Missing, unknown, Codex, Claude, and DeepSeek Harness identities fail closed: write tools are removed and mutating actions are denied. DeepSeek Harness is an external execution delegate invoked by Zinjira through `miz.dsh.*`, not an MIZ execution agent or Planner/Reviewer role.
- Test: `tests/integration/opencode-plugin-orchestration.test.ts` proves a Zinjira context works, Codex and missing identities lose write tools and lease claim, and Claude permission requests are denied.

### Criterion 9 — Direct task manager calls — Implemented (closed)
- Evidence: completion gate enforced in `OpencodeIntegration.callTool` for `miz.transition_task` (to `COMPLETED`) and `miz.queue.release` (outcome `completed`).
- Direct guard: `TaskManager.transitionTask` accepts an optional fail-closed `completionGuard` and runs it before releasing the lock or persisting `COMPLETED`. `src/mcp/server.ts` injects `createLocalizationCompletionGuard` with the shared `LocalizationGateService`, so direct calls obey the same localization gate.
- Tests: `tests/unit/core/task-manager.test.ts` proves a denying guard blocks completion and leaves the task in `REVIEW_PENDING`; `tests/unit/mcp/localization-mcp.test.ts` proves a direct `TaskManager` call with the injected localization guard is blocked for a locale checkpoint and keeps the lock.

## Status legend

- Implemented: source behavior exists and dedicated tests prove it.
- Partial: core behavior exists but a named gap remains.
- Verified: confirmed by the full test suite / typecheck.
- Blocked: cannot be completed safely in scope.
