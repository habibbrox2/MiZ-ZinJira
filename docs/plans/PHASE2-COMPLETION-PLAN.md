# MIZ Phase 2 Completion Plan

Date: 2026-12-26
Status: Partially complete — see completion definition.

## Objective

Close the evidence gaps found in `docs/audits/PHASE2-ACCEPTANCE-AUDIT.md` without weakening existing queue, approval, security, or verification controls, and add the Zinjira exclusive-agent policy and Localization Quality Engine.

## Work completed in this change

1. Added `src/agents/zinjira/agent-policy.ts` (exclusive Zinjira execution policy, fail-closed guard, audit metadata).
2. Wired Zinjira authorization into every MCP tool call in `src/mcp/opencode-integration.ts`.
3. Added the Localization Quality Engine under `src/localization/`:
   - deterministic structural validation (encoding, Unicode, placeholders, ICU, markup, duplicates, missing keys, empty labels, untranslated strings),
   - language/script detection (Bengali, English, Arabic, Hindi, Chinese, Japanese, mixed),
   - technical-term protection, terminology checks, punctuation/formatting suggestions,
   - extraction adapters (JSON, JS/TS, HTML, CSS, PHP, YAML, Markdown),
   - content-hashed report, approved exceptions, stale-report detection, quality gate,
   - optional semantic reviewer that never hard-fails on low confidence.
4. Integrated localization completion blocking into MCP `transition_task` → `COMPLETED` and `queue.release` → `completed`.
5. Added 5 localization MCP tools (`analyze`, `validate`, `report`, `quality_gate`, `exceptions`).
6. Added dedicated tests: Zinjira (11), localization engine (30), localization MCP integration (7).
7. Added architecture/plan docs and changelog; added `skills/miz-localization-quality/SKILL.md`.

## Remaining prioritized remediation

| Priority | Gap | Smallest safe change | Required verification |
|---|---|---|---|
| P1 | Universal Action Protocol provider-wide deployment (criterion 4) | Add per-adapter protocol matrix tests + audit hook | New focused tests |
| P1 | Broker end-to-end execution test (criterion 7) | One integration test: MCP request → approval → consume → execute | New integration test |
| P2 | Production MCP handler adapters (criterion 3) | Add adapters behind existing approval gate | Unit + integration tests |
| P2 | Plugin-level agent identity guard (criterion 8) | Use a stable OpenCode agent identifier if available | Plugin tests |
| P3 | Direct `TaskManager` completion guard (criterion 9) | Optional injected guard | TaskManager tests |
| P3 | Argument validator cache metrics (criterion 6) | Real hit/miss counters | Validator tests |

## Verification plan

1. Focused new tests: Zinjira, localization engine, localization MCP.
2. Existing security and core regression tests.
3. Full Vitest suite.
4. `tsc --noEmit` (lint script), `tsc` (build).
5. Git diff review.

## Completion definition

Phase 2 is formally complete only when criteria 4 and 7 have verified tests or a written scope acceptance, and no criterion is marked Partial without an accepted risk. This change does not claim formal completion.

## Rollback

See `docs/plans/ZINJIRA-MIGRATION-PLAN.md` and `docs/plans/LOCALIZATION-QUALITY-ENGINE-PLAN.md` for reversible steps. No data migration, no deletion of existing agents/providers, no change to `src/deepseek-harness-bridge.ts`.
