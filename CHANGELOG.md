# Changelog

All notable changes to MIZ are recorded here.

## [Unreleased] — 2026-12-26

### Changed — Codex DeepSeek provider configuration
- The Codex adapter now accepts explicit model and provider settings for OpenAI-compatible providers such as DeepSeek, through constructor options or `MADE_IN_ZINJIRA_CODEX_*` / `SPECWEFT_CODEX_*` environment variables.
- Codex provider settings are passed as `-m` and `-c model_provider=...` / `model_providers.<id>.*` overrides. API keys are injected only into the configured environment variable.
- Added 2 Codex adapter tests for constructor and environment-based DeepSeek configuration.

### Changed — DeepSeek Harness boundary clarification
- DeepSeek Harness is now documented as an external execution delegate invoked by Zinjira through `miz.dsh.*`, not an MIZ execution agent identity or Planner/Reviewer role.
- The `deepseek-harness` identity is denied direct MIZ access (`AGENT_NOT_AUTHORIZED`).
- Added a localization MCP test proving Zinjira can invoke the bridge while the DeepSeek identity is denied.

### Changed — Planner/Reviewer roles
- Codex is now an optional Planner or Reviewer instead of Planner-only.
- Claude Code is now an optional Reviewer or Planner instead of Reviewer-only.
- DeepSeek Harness is added as a non-execution Planner/Reviewer role in the Zinjira agent policy. Its existing `src/deepseek-harness-bridge.ts` code and `miz.dsh.*` MCP tools are unchanged.
- Codex and Claude adapters accept an optional `role: "planner" | "reviewer"` input and pass it through `MADE_IN_ZINJIRA_AGENT_ROLE` / `SPECWEFT_AGENT_ROLE`.
- Denial rule for non-execution roles is now `AGENT_NOT_EXECUTOR_PLANNER_REVIEWER`.

### Added — Criterion 8 and 9 guards
- `.opencode/plugins/miz-task-orchestration.ts` now calls `authorizeAgentExecution` in the context and write-permission hooks. It reads agent identity from event fields (`agentId`, `agentID`, `agent`, `agent.id`, `agent.name`) and optional `MIZ_PLUGIN_AGENT_ID`. Missing, unknown, Codex, Claude, or DeepSeek Harness identities fail closed: write tools are removed and mutating actions are denied.
- `TaskManager.transitionTask` accepts an optional fail-closed `completionGuard`. The MCP server wiring injects `createLocalizationCompletionGuard` with the shared `LocalizationGateService`, so direct `COMPLETED` transitions obey the same localization gate as MCP calls.
- Tests: plugin identity guard (`tests/integration/opencode-plugin-orchestration.test.ts`, now 5 tests), TaskManager completion guard (`tests/unit/core/task-manager.test.ts`, now 13), direct TaskManager localization guard (`tests/unit/mcp/localization-mcp.test.ts`, now 13).

### Added — Zinjira exclusive MIZ execution agent
- New `src/agents/zinjira/agent-policy.ts` with `MIZ_AGENT_POLICY = "ZINJIRA_ONLY"`, canonical `zinjira` identity, fixed alias map, fail-closed `authorizeAgentExecution`, and metadata-only audit hook. Legacy `opencode` aliases require explicit configuration.
- All MCP tool calls in `src/mcp/opencode-integration.ts` now pass through Zinjira authorization. Codex and Claude are denied execution, delegation, fallback, orchestration, queue, resume, checkpoint, MCP, and plugin actions.
- MCP authorization fails closed when `agentId` is missing and no trusted host identity is wired. `src/mcp/server.ts` passes `trustedHostAgentId` explicitly (`MIZ_MCP_HOST_AGENT_ID`, default `zinjira`). Legacy alias support requires `MIZ_ALLOW_LEGACY_OPENCODE_ALIAS=true`.
- 13 unit tests in `tests/unit/agents/zinjira/agent-policy.test.ts`.

### Added — Localization Quality Engine
- New module `src/localization/` with deterministic structural validation (encoding, Unicode NFC, placeholders/ICU, markup/entities, duplicate/missing keys, empty labels, untranslated strings), language/script detection (Bengali, English, Arabic, Hindi, Chinese, Japanese, mixed), technical-term protection, terminology checks, punctuation/formatting heuristics, extraction adapters (JSON, JS/TS, HTML, CSS, PHP, YAML, Markdown), SHA-256 content-hashed reports, approved exceptions, stale-report detection, and a completion quality gate.
- Optional semantic reviewer that never hard-fails on low confidence and never auto-translates content.
- MCP tools: `miz.localization.analyze`, `miz.localization.validate`, `miz.localization.report`, `miz.localization.quality_gate`, `miz.localization.exceptions` (with legacy `made-in-zinjira.*` and `specweft.*` aliases).
- Localization completion gate blocks `transition_task` → `COMPLETED` and `queue.release` → `completed` when a localization-required report is missing, stale, invalid, or failed. Locale-style changed files from the request or the latest queue checkpoint require a report even when no analysis has run.
- 30 unit tests in `tests/unit/localization/localization-engine.test.ts` and 13 integration tests in `tests/unit/mcp/localization-mcp.test.ts`.
- Skill `skills/miz-localization-quality/SKILL.md`.

### Added — Documentation
- `docs/audits/PHASE2-ACCEPTANCE-AUDIT.md`
- `docs/audits/PHASE2-ACCEPTANCE-MATRIX.md`
- `docs/plans/PHASE2-COMPLETION-PLAN.md`
- `docs/architecture/ZINJIRA-EXCLUSIVE-AGENT.md`
- `docs/architecture/LOCALIZATION-QUALITY-ENGINE.md`
- `docs/plans/ZINJIRA-MIGRATION-PLAN.md`
- `docs/plans/LOCALIZATION-QUALITY-ENGINE-PLAN.md`
- This `CHANGELOG.md`.

### Changed
- `src/mcp/opencode-integration.ts`: Zinjira authorization guard, localization tools, completion gate.
- Existing state machine, queue, checkpoint, resume, approval, policy, and verification behavior preserved. `src/deepseek-harness-bridge.ts` unchanged.

### Verification
- Full suite: 34 test files / 313 tests passed.
- Focused end-to-end MCP broker approval test: `tests/integration/mcp-broker-approval.test.ts`.
- Provider compatibility matrix test: `tests/unit/model-adapters/provider-compatibility-matrix.test.ts` (6 tests).
- `tsc --noEmit`: passed.
- Baseline before this change: 29 files / 243 tests; `tsc --noEmit` passed.

### Known limitations / open Phase 2 gaps
- Criterion 4: Provider compatibility is closed by the provider compatibility matrix test and explicit scope acceptance. Core UAP v1.0 and the Level 3 text adapter are proven to emit and consume UAP v1.0. Level 1/2 and the OpenCode, Codex, and Claude CLI adapters are documented as uncovered and accepted out of scope. Do not claim universal deployment.
- Criterion 3: Production MCP filesystem/terminal/browser handler adapters are explicitly accepted as out of scope for Phase 2 (accepted 2026-12-26). Reopen if a future task needs them.
- Criterion 8: OpenCode plugin context and write-permission hooks now enforce the Zinjira agent identity. Missing or non-Zinjira identities fail closed. The host must supply `agent: "zinjira"` or set `MIZ_PLUGIN_AGENT_ID`.
- Criterion 9: Direct `TaskManager.transitionTask` calls to `COMPLETED` run the injected completion guard when one is configured. The MCP server wiring injects the shared localization guard.
- Host-native execution is not an OS security boundary.

### Final decision
- **NOT PRODUCTION READY.** Criteria 3, 4, 7, 8, and 9 are closed. Formal Phase 2 sign-off is pending PR checks.
