# MIZ Phase 2 Acceptance Audit

Date: 2026-12-26
Revalidation: 2026-12-29
Scope: Read-only audit of the MIZ repository before implementation.
Classification: Complex (security + task lifecycle + new engine).

## Repository baseline

- Workspace: `F:\Development\Tools\MIZ`
- Audited branch: `fix/opencode-miz-queue-tool-detection-20261225` (clean worktree, upstream tracked)
- HEAD at audit time: `84afe22 docs: reconcile MIZ UAB phase 2 status`
- Remote: `origin` = `https://github.com/habibbrox2/MiZ-ZinJira.git`
- Tags present: `v0.2.0`, `v0.3.0`
- Package version: `0.3.0`
- Scripts: `build` = `tsc`, `test` = `vitest run`, `lint` = `tsc --noEmit`
- Test runner: Vitest 2.1.x, include `tests/**/*.test.ts`
- Baseline validation (before any change):
  - `node_modules/.bin/vitest.cmd run --reporter=dot` → **29 files, 243 tests passed**
  - `node_modules/.bin/tsc.cmd --noEmit` → **exit 0**

No inherited uncommitted changes existed at audit time. `src/deepseek-harness-bridge.ts` was not modified.

## Existing implementation inventory

| Area | Files | Observed behavior |
|---|---|---|
| Task orchestration | `src/core/zinjira.ts`, `task-manager.ts`, `state-machine.ts`, `persistence.ts`, `task-orchestration-store.ts`, `recovery.ts` | Persistent SQL + file-backed FIFO queue, leases, fencing tokens, checkpoints, resume acknowledgement, cross-process locking |
| State machine | `src/core/state-machine.ts` | 13 states; `VERIFYING -> REVIEW_PENDING -> COMPLETED`; tests pin exact state count |
| Verification | `src/verification/verification-engine.ts` | Spawns check commands with argument arrays; non-zero exit = failed; sanitized evidence |
| Model adapters | `src/model-adapters/level1.ts`, `level2.ts`, `level3.ts` | Level 2 JSON mode and Level 3 `<MIZ_ACTION>` text protocol |
| Universal Action Protocol | `src/universal-action-protocol.ts` | v1.0 message types, factories, strict parsers, schema validation |
| Tool registry | `src/tool-registry.ts` | 9 `ApprovalClass` schemas, schema normalization, `MCPIntegration` with mandatory authorization gate |
| Argument validator | `src/argument-validator.ts` | Schema validation, TTL cache, batch validation, middleware; `approved` always false |
| Policy engine | `src/security/policy-engine.ts`, `policy-types.ts` | Default DENY, allowlist, exclusions, traversal/ADS/device checks, command policy |
| Approval | `src/security/approval-manager.ts`, `approval-types.ts` | Bound approvals, single-use nonce, expiry, atomic consume |
| Broker | `src/mcp/broker-integration.ts`, `src/security/broker-approval.ts` | Gateway evaluation contract and broker approval module |
| Agents | `src/agents/{opencode,codex,claude}/adapter.ts` | Separate CLI adapters using argument arrays |
| MCP | `src/mcp/server.ts`, `opencode-integration.ts` | `miz.*` tools plus legacy `made-in-zinjira.*` and `specweft.*` aliases |
| Plugin | `.opencode/plugins/miz-task-orchestration.ts` | Session lease enforcement, checkpoint/resume, FIFO nudging, model-switch detection |
| Localization | none found | No localization module or locale validation existed before this work |
| Exclusive agent | none found | No canonical Zinjira execution guard existed before this work; `opencode`/`codex`/`claude` were separate `AgentKind` values |

## Criterion-by-criterion evidence

### 1. Model Adapter Level 2 — JSON-mode structured output — Implemented
- Source: `src/model-adapters/level2.ts`
- Tests: `tests/level2-adapter.test.ts` (5 tests)
- Gap: none material for Phase 2 scope.

### 2. Model Adapter Level 3 — text-only protocol and MIZ action parsing — Implemented
- Source: `src/model-adapters/level3.ts`
- Tests: `tests/level3-adapter.test.ts` (4 tests)
- Gap: universal protocol deployment across providers not proven by this adapter alone.

### 3. Tool Registry — schema registration and MCP integration — Implemented; production filesystem/terminal/browser adapters accepted out of scope
- Source: `src/tool-registry.ts`, `ToolRegistry`, `MCPIntegration`
- Tests: `tests/tool-registry.test.ts` (8 tests)
- Evidence: 9 schemas registered; schema normalization; nested object/array validation; handler execution requires an explicit trusted authorization gate; argument/context snapshots isolate TOCTOU mutation.
- Explicit scope acceptance (2026-12-26): the production MCP filesystem, terminal, and browser handler adapters named in `PHASE2-ROADMAP.md` are accepted as out of scope for Phase 2 acceptance. The production MCP surface for this release is the task/orchestration, git approval, and localization tool set in `src/mcp/opencode-integration.ts`. Browser handler support has no approved runtime dependency in this repository, and filesystem/terminal handlers need separate broker approval wiring and tests before they can be enabled safely.
- Residual risk: code that expects MIZ-routed production filesystem, terminal, or browser MCP handlers cannot use them until separately implemented. Host-native agent tools remain outside MIZ control, as already documented.

### 4. Universal Action Protocol — implementation and provider compatibility — Closed (matrix test + scope acceptance)
- Source: `src/universal-action-protocol.ts`, `src/model-adapters/level3.ts`
- Tests: `tests/unit/model-adapters/provider-compatibility-matrix.test.ts` (6 tests)
- Evidence: protocol v1.0 factories and strict parsers; unstructured text is never treated as success; approval decisions still require broker validation. The compatibility matrix proves the core protocol and Level 3 text adapter emit and consume all five UAP v1.0 message types. The Level 3 adapter emits a UAP `tool_call` via `createToolCall` and parse/validates messages through `parseModelOutput` / `validateProtocolMessage`.
- Uncovered adapters (documented): Level 1 is an abstract interface with no concrete provider implementation; Level 2 emits a JSON prompt using `operation: "tool_call"` and parses `{ success, data }`, not a UAP envelope; the OpenCode, Codex, and Claude CLI adapters do not import or emit/consume UAP v1.0.
- Explicit scope acceptance (2026-12-26): the uncovered adapters are accepted as out of scope for Phase 2. Do not claim universal deployment.

### 5. Policy Engine — approval classes and tool-specific policy decisions — Implemented (with broker hooks delegated)
- Source: `src/security/policy-engine.ts`, `policy-types.ts`, `src/security/approval-types.ts`
- Tests: `tests/unit/security/policy-engine.test.ts`, `sec-policy.test.ts`, `security-regression.test.ts`
- Evidence: default DENY, agent/project/operation permission checks, path canonicalization, traversal/ADS/device rejection, command policy with allowlist arguments/cwd/env.
- Gap: tool-specific authorization is intentionally delegated to the registry/broker layers; see criterion 7.

### 6. Argument Validator — schema, caching, batch, error handling — Implemented (minor limitation)
- Source: `src/argument-validator.ts`
- Tests: `tests/argument-validator.test.ts` (7 tests)
- Evidence: TTL cache with FIFO eviction, batch validation, middleware, defensive copies, `approved` never true.
- Limitation: `getCacheStats()` returns placeholder zeros; no hit/miss counters.

### 7. Broker integration — approval lifecycle and execution safety — Implemented
- Source: `src/security/approval-manager.ts`, `src/security/broker-approval.ts`, `src/mcp/broker-integration.ts`
- Tests: `tests/unit/security/approval-manager.test.ts`, `tests/integration/mcp-broker-approval.test.ts` (1 focused end-to-end test)
- Evidence: approvals bound to task/project/session/operation/target/arguments/hash/expiry/single-use nonce; mismatches rejected; atomic consume; agent cannot approve own operation. The integration test runs MCP tool request → approval creation → human decision → atomic consume → Git commit in a temporary repository, and verifies replay is rejected without a second commit.

### 8. Agent integration — ownership, identity, delegation, fallback — Implemented at MCP and plugin boundaries
- Before: `AgentKind` = `opencode | codex | claude`; no centralized execution authorization; any agent kind could be passed to `MCPIntegration.invoke`.
- Added: `src/agents/zinjira/agent-policy.ts` with `MIZ_AGENT_POLICY = "ZINJIRA_ONLY"`, canonical `zinjira` identity, alias map, fail-closed `authorizeAgentExecution`, audit metadata. Wired into `OpencodeIntegration.callTool`, so every MCP tool call passes through Zinjira authorization.
- Tests: `tests/unit/agents/zinjira/agent-policy.test.ts` (13), `tests/unit/mcp/localization-mcp.test.ts` (13), `tests/integration/opencode-plugin-orchestration.test.ts` (5). Missing `agentId` fails closed unless the MCP server wiring supplies a trusted host identity; legacy `opencode` aliases require explicit configuration.
- Plugin guard: `.opencode/plugins/miz-task-orchestration.ts` calls `authorizeAgentExecution` in the context and write-permission hooks. It reads identity from event fields (`agentId`, `agentID`, `agent`, `agent.id`, `agent.name`) and optional `MIZ_PLUGIN_AGENT_ID`. Missing, unknown, Codex, Claude, and DeepSeek Harness identities fail closed: write tools are removed and mutating actions are denied. Native agent tools remain outside MIZ control, as documented in `docs/architecture/security-model.md`.

### 9. Verification integration — evidence collection and quality-gate behavior — Implemented, extended
- Source: `src/verification/verification-engine.ts`; new `src/localization/quality-gate.ts`
- Tests: `tests/unit/verification/verification-engine.test.ts` (5)
- Evidence: non-zero/null exit codes never pass; output sanitized; localization completion gate now blocks `COMPLETED` transitions and completed `queue.release` when a required report is failed/stale/invalid/missing, including when locale-style changed files exist in the request or latest queue checkpoint and no analysis has run yet.
- Direct guard: `TaskManager.transitionTask` accepts an optional fail-closed `completionGuard` and runs it before releasing the lock or persisting `COMPLETED`. `src/mcp/server.ts` injects `createLocalizationCompletionGuard` with the shared `LocalizationGateService`, so direct completion calls obey the same gate. Tests: `tests/unit/core/task-manager.test.ts` (13), `tests/unit/mcp/localization-mcp.test.ts` (13).

### 10. Phase 1 regression compatibility — Preserved
- Full suite passes after changes. See test report.

### 11. Queue, checkpoint, resume, FIFO preservation — Preserved
- Existing tests `tests/unit/core/task-orchestration-store.test.ts`, `tests/integration/core/task-orchestration-cross-process.test.ts`, `tests/unit/mcp/opencode-integration.test.ts` pass unchanged.
- State machine states were intentionally not changed, because `tests/unit/core/state-machine.test.ts` pins the exact 13 states.

### 12. Security and permission boundaries — Preserved and extended
- No existing security control was removed or weakened.
- Localization MCP tools accept inline content only, reject absolute/`..`/`.`/drive paths, cap file count and size, treat content as data, and require Zinjira authorization.
- Localization exceptions must be approved (`approved: true`, non-empty justification, approver) or they are ignored.
- Reports are bound to a SHA-256 content hash; stale PASS reports are rejected.

### 13. Documentation and acceptance evidence — Updated, with open gaps recorded here and in the matrix.

## Missing implementation / tests found at audit

1. No localization engine (validation, extraction, report, hash, gate) — added in this change.
2. No exclusive execution agent policy or canonical Zinjira identity — added in this change.
3. No dedicated test for provider-wide UAP deployment — closed by `tests/unit/model-adapters/provider-compatibility-matrix.test.ts`; uncovered adapters are documented and accepted out of scope.
4. No production MCP filesystem/terminal/browser handler adapters from the Phase 2 roadmap — still open.
5. No plugin-level agent-identity guard — closed: added to `.opencode/plugins/miz-task-orchestration.ts` and covered by plugin tests.

## Security concerns

- Prompt injection through localization strings: content is never executed or interpreted as instructions.
- Path traversal: rejected in localization inputs and in policy engine.
- Stale PASS reuse: prevented by content-hash staleness check.
- Unauthorized exception approval: only explicitly approved, justified exceptions apply.
- Agent impersonation: identity is resolved through a fixed alias map; unknown/missing identity fails closed. The MCP server wiring passes a trusted host identity explicitly. Legacy `opencode` aliases require explicit configuration. Codex and Claude Code are named Planner/Reviewer roles and are denied execution. DeepSeek Harness is an external execution delegate invoked by Zinjira through `miz.dsh.*`; the `deepseek-harness` identity is denied direct MIZ access.
- Residual: host-native execution is not an OS security boundary (pre-existing, documented).

## Regression / dependency risks

- Adding MCP tools changes the tool list; existing tests check containment, not exact counts, and still pass.
- MCP `callTool` now fails closed when `agentId` is omitted unless the MCP server wiring passes a trusted host identity. Legacy `opencode` aliases are disabled unless explicit configuration enables them.
- No new runtime dependency was added.

## Latest verification

- Full suite: **33 test files / 325 tests passed** (`node_modules/.bin/vitest.cmd run --reporter=dot`).
- TypeScript check: `node_modules/.bin/tsc.cmd --noEmit` passed.
- Closed since the first audit: criterion 3 (explicit scope acceptance), criterion 4 (provider compatibility matrix test plus documented scope acceptance), criterion 7 (focused MCP broker end-to-end approval test), localization missing-report completion gate, and fail-closed MCP Zinjira authorization when `agentId` is missing.

## Completion definition (for formal Phase 2 sign-off)

1. Criteria 1–2, 5, 6, 10–12 remain verified.
2. Criterion 7 is now Implemented with a dedicated integration test.
3. Criterion 3 is closed by explicit scope acceptance for production filesystem/terminal/browser MCP handler adapters. Criterion 4 is closed by the provider compatibility matrix test and explicit scope acceptance for the uncovered adapters.
4. Criteria 8 and 9 are implemented with dedicated tests; criterion 13 records the current evidence.
5. Full suite, typecheck, lint, and build must pass.

Criteria 3 (scope acceptance), 4 (provider compatibility matrix plus scope acceptance), 7 (integration test), 8 (plugin identity guard), and 9 (TaskManager completion guard) are closed. Formal Phase 2 sign-off and production readiness remain pending PR checks. See `docs/audits/PHASE2-ACCEPTANCE-MATRIX.md`.
