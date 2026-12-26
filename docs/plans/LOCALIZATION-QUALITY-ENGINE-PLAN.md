# Localization Quality Engine Plan

Date: 2026-12-26

## Objective

Add a language-agnostic, deterministic-first localization validation engine and integrate it into the MIZ task lifecycle without weakening existing verification, security, or queue controls.

## Delivered

1. Types and configuration (`src/localization/types.ts`, `config.ts`).
2. Language/script detector (`detector.ts`).
3. Deterministic validators (`validators.ts`): encoding, Unicode, placeholders/ICU, markup, mixed language, untranslated, terminology, punctuation/formatting.
4. Extraction adapters (`adapters.ts`): JSON, JS/TS, HTML, CSS, PHP, YAML, Markdown, plus registry.
5. Analyzer and report (`analyzer.ts`, `hash.ts`) with SHA-256 content hash and optional semantic review.
6. Quality gate and completion guard (`quality-gate.ts`).
7. MCP tools (`src/mcp/opencode-integration.ts`): analyze, validate, report, quality_gate, exceptions.
8. Zinjira authorization for all MCP tool calls.
9. Tests (`tests/unit/localization/localization-engine.test.ts`, `tests/unit/mcp/localization-mcp.test.ts`).
10. Skill (`skills/miz-localization-quality/SKILL.md`) and documentation.

## Design decisions

- Kept the 13-state state machine unchanged because existing tests pin the exact state count. Localization is enforced as a completion gate around `COMPLETED`.
- Quality gate blocks on error/critical findings; warnings and suggestions are informational unless configured otherwise.
- Placeholder mismatch (`LOC-PH-002`) is blocking because it can break runtime formatting.
- Semantic review findings never block completion.
- No new runtime dependency; hashing uses Node `crypto`.

## Verification

- Focused: localization engine (30) + MCP integration (7) + Zinjira policy (11).
- Regression: full suite (32 files / 291 tests passed at time of writing).
- Typecheck: `tsc --noEmit` pass.
- Build: `tsc` pass.

## Known limitations

See `docs/architecture/LOCALIZATION-QUALITY-ENGINE.md`.

## Rollback

See the rollback section in `docs/architecture/LOCALIZATION-QUALITY-ENGINE.md`.
