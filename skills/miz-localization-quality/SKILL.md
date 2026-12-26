---
name: miz-localization-quality
description: "Run deterministic localization quality validation and interpret reports for MIZ tasks."
---

# MIZ Localization Quality

## When to invoke

Call localization validation when a task adds or changes user-facing text or translation resources (for example `locales/*.json`, `i18n/`, `messages.<locale>.json`, UI strings in HTML/JS/TS/PHP/Markdown).

## Tools

- `miz.localization.analyze` — analyze inline files, store a content-hashed report for the task.
- `miz.localization.validate` — quick gate decision for inline files.
- `miz.localization.report` — read the stored report.
- `miz.localization.quality_gate` — check completion eligibility, including staleness.
- `miz.localization.exceptions` — inspect which exceptions are approved.

All execution must run as Zinjira. Never pass another agent identity.

## Supported extraction adapters

JSON, JavaScript/TypeScript, HTML, CSS, PHP, YAML, Markdown. Files with other extensions are reported as skipped, not failed.

## False-positive handling

- Add framework, brand, API, and product names to `protectedTerms` or keep them in the default list.
- Keep intentional bilingual UI text by setting `allowMixedLanguage: true` or adding exceptions.
- Terminology checks use the project's `terminology` dictionary and are warnings by default.

## Report interpretation

- `errors` with `blocksCompletion: true` block completion.
- `warnings` and `suggestions` do not block unless configured.
- `qualityGateStatus`: `PASS`, `FAIL`, `INVALID`, or `STALE`.
- Always check `contentHash` freshness before trusting a PASS. Re-run analysis after any file change.

## Exceptions

Exceptions are honored only with a matching rule, a non-empty justification, `approved: true`, and an approver. Never self-approve. Keep the finding visible.

## Quality gate behavior

- A localization-required task cannot reach `COMPLETED` with a missing, stale, invalid, or failed report.
- Semantic review findings never block completion. Low-confidence AI output is a suggestion.
- Never auto-translate or overwrite source content.

## Required tests

Add or update tests for any change to validation rules, adapters, hashing, gate behavior, MCP inputs, and authorization.
