# Changelog

All notable changes to MIZ are recorded here.

## [Unreleased] — 2026-12-26

### Added — Zinjira exclusive MIZ execution agent
- New `src/agents/zinjira/agent-policy.ts` with `MIZ_AGENT_POLICY = "ZINJIRA_ONLY"`, canonical `zinjira` identity, fixed alias map (including legacy `opencode`), fail-closed `authorizeAgentExecution`, and metadata-only audit hook.
- All MCP tool calls in `src/mcp/opencode-integration.ts` now pass through Zinjira authorization. Codex and Claude are denied execution, delegation, fallback, orchestration, queue, resume, checkpoint, MCP, and plugin actions.
- 11 unit tests in `tests/unit/agents/zinjira/agent-policy.test.ts`.

### Added — Localization Quality Engine
- New module `src/localization/` with deterministic structural validation (encoding, Unicode NFC, placeholders/ICU, markup/entities, duplicate/missing keys, empty labels, untranslated strings), language/script detection (Bengali, English, Arabic, Hindi, Chinese, Japanese, mixed), technical-term protection, terminology checks, punctuation/formatting heuristics, extraction adapters (JSON, JS/TS, HTML, CSS, PHP, YAML, Markdown), SHA-256 content-hashed reports, approved exceptions, stale-report detection, and a completion quality gate.
- Optional semantic reviewer that never hard-fails on low confidence and never auto-translates content.
- MCP tools: `miz.localization.analyze`, `miz.localization.validate`, `miz.localization.report`, `miz.localization.quality_gate`, `miz.localization.exceptions` (with legacy `made-in-zinjira.*` and `specweft.*` aliases).
- Localization completion gate blocks `transition_task` → `COMPLETED` and `queue.release` → `completed` when a localization-required report is missing, stale, invalid, or failed.
- 30 unit tests in `tests/unit/localization/localization-engine.test.ts` and 7 integration tests in `tests/unit/mcp/localization-mcp.test.ts`.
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
- Full suite: 32 test files / 291 tests passed.
- `tsc --noEmit`: passed.
- Baseline before this change: 29 files / 243 tests; `tsc --noEmit` passed.

### Known limitations / open Phase 2 gaps
- Universal Action Protocol provider-wide deployment is not verified.
- End-to-end MCP broker approval test is not present.
- Production MCP filesystem/terminal/browser handler adapters are not present.
- OpenCode plugin has no separate agent-identity guard (relies on host runtime and lease ownership).
- Direct `TaskManager` completion calls bypass the MCP-boundary localization gate.
- Host-native execution is not an OS security boundary.
