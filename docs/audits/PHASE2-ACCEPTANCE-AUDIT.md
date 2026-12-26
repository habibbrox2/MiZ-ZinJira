# MIZ Phase 2 Acceptance Audit

Date: 2026-12-26
Scope: Read-only audit of the MIZ repository before implementation.
Classification: Complex (security + task lifecycle + new engine).

## Repository baseline

- Workspace: `F:\Development\Tools\MIZ`
- Audited branch: `fix/opencode-miz-queue-tool-detection-20261225` (clean worktree, upstream tracked)
- HEAD at audit time: `84afe22 docs: reconcile MIZ UAB phase 2 status`
- Remote: `origin` = `git@github.com:habibbrox2/miz.git`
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
| Task orchestration | `src/core/orchestrator.ts`, `task-manager.ts`, `state-machine.ts`, `persistence.ts`, `task-orchestration-store.ts`, `recovery.ts` | Persistent SQL + file-backed FIFO queue, leases, fencing tokens, checkpoints, resume acknowledgement, cross-process locking |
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

### 3. Tool Registry — schema registration and MCP integration — Partial
- Source: `src/tool-registry.ts`, `ToolRegistry`, `MCPIntegration`
- Tests: `tests/tool-registry.test.ts` (8 tests)
- Evidence: 9 schemas registered; schema normalization; nested object/array validation; handler execution requires an explicit trusted authorization gate; argument/context snapshots isolate TOCTOU mutation.
- Gap: registry + MCP bridge exist, but production filesystem/terminal/browser MCP handler adapters mentioned in `PHASE2-ROADMAP.md` are not present in this repository.

### 4. Universal Action Protocol — implementation and provider compatibility — Partial
- Source: `src/universal-action-protocol.ts`
- Evidence: protocol v1.0 factories and strict parsers; unstructured text is never treated as success; approval decisions still require broker validation.
- Gap: provider-wide deployment across every provider adapter is not verified; no dedicated provider matrix test exists.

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

### 7. Broker integration — approval lifecycle and execution safety — Partial
- Source: `src/security/approval-manager.ts`, `src/security/broker-approval.ts`, `src/mcp/broker-integration.ts`
- Tests: `tests/unit/security/approval-manager.test.ts`
- Evidence: approvals bound to task/project/session/operation/target/arguments/hash/expiry/single-use nonce; mismatches rejected; atomic consume; agent cannot approve own operation.
- Gap: end-to-end broker execution through MCP with the full approval lifecycle is not covered by a dedicated integration test. Risk: Medium.

### 8. Agent integration — ownership, identity, delegation, fallback — Was Missing; now Partial → Implemented at MCP boundary
- Before: `AgentKind` = `opencode | codex | claude`; no centralized execution authorization; any agent kind could be passed to `MCPIntegration.invoke`.
- Added: `src/agents/zinjira/agent-policy.ts` with `MIZ_AGENT_POLICY = "ZINJIRA_ONLY"`, canonical `zinjira` identity, alias map, fail-closed `authorizeAgentExecution`, audit metadata. Wired into `OpencodeIntegration.callTool`, so every MCP tool call passes through Zinjira authorization.
- Tests: `tests/unit/agents/zinjira/agent-policy.test.ts` (11), `tests/unit/mcp/localization-mcp.test.ts` (7).
- Remaining gap: `.opencode/plugins/miz-task-orchestration.ts` has no agent-identity guard of its own. It enforces session/lease ownership and runs inside the OpenCode host (resolved to Zinjira via the legacy alias). Native agent tools remain outside MIZ control, as already documented in `docs/architecture/security-model.md`. Risk: Medium (documented).

### 9. Verification integration — evidence collection and quality-gate behavior — Implemented, extended
- Source: `src/verification/verification-engine.ts`; new `src/localization/quality-gate.ts`
- Tests: `tests/unit/verification/verification-engine.test.ts` (5)
- Evidence: non-zero/null exit codes never pass; output sanitized; localization completion gate now blocks `COMPLETED` transitions and completed `queue.release` when a required report is failed/stale/invalid/missing.
- Gap: direct `TaskManager.transitionTask` calls bypass the MCP-boundary gate. Risk: Low.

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
3. No dedicated test for provider-wide UAP deployment.
4. No end-to-end MCP broker approval test.
5. No production MCP filesystem/terminal/browser handler adapters from the Phase 2 roadmap.
6. No plugin-level agent-identity guard.

## Security concerns

- Prompt injection through localization strings: content is never executed or interpreted as instructions.
- Path traversal: rejected in localization inputs and in policy engine.
- Stale PASS reuse: prevented by content-hash staleness check.
- Unauthorized exception approval: only explicitly approved, justified exceptions apply.
- Agent impersonation: identity is resolved through a fixed alias map; unknown/missing identity fails closed; Codex/Claude are named planner/reviewer roles and are denied execution.
- Residual: host-native execution is not an OS security boundary (pre-existing, documented).

## Regression / dependency risks

- Adding MCP tools changes the tool list; existing tests check containment, not exact counts, and still pass.
- MCP `callTool` now authorizes with default `opencode` when `agentId` is omitted, preserving existing callers while rejecting explicit non-Zinjira agents.
- No new runtime dependency was added.

## Completion definition (for formal Phase 2 sign-off)

1. Criteria 1–2, 5, 6, 10–12 remain verified.
2. Criteria 3, 4, 7 need either implementation + dedicated tests or explicit written acceptance of scope reduction.
3. Criteria 8, 9, 13 must record their boundary limitations.
4. Full suite, typecheck, lint, and build must pass.

Phase 2 is **not formally accepted as fully complete** at the end of this change because criteria 4 and 7 remain Partial. See `docs/audits/PHASE2-ACCEPTANCE-MATRIX.md`.
