# MIZ Localization Quality Engine

## Purpose

Deterministic, language-agnostic, provider-independent localization validation integrated with the MIZ task lifecycle. It works without an AI provider. An optional semantic reviewer can add findings, but low-confidence AI output never becomes a hard failure and never auto-translates content.

## Architecture

```
src/localization/
  types.ts          shared types (issues, report, config, adapters)
  config.ts         defaults, rule metadata, exception sanitization
  detector.ts       language/script detection
  validators.ts     deterministic validators + technical-term protection
  adapters.ts       extraction adapters + registry
  hash.ts           SHA-256 content hashing
  analyzer.ts       orchestration + report builder + optional semantic review
  quality-gate.ts   gate evaluation, stale detection, completion guard
  index.ts          public exports
```

## Validation layers

### Layer 1 — deterministic structural
- Invalid encoding indicators (replacement character, mojibake) — `LOC-ENC-001`
- Malformed Unicode (unpaired surrogates, control characters) — `LOC-ENC-001`
- Broken normalization (non-NFC) — `LOC-UNI-001`
- Malformed resource structure — `LOC-STR-001`
- Duplicate translation keys — `LOC-STR-002`
- Missing translation keys for required locales — `LOC-STR-003`
- Empty user-facing labels — `LOC-STR-004`
- Placeholder mismatch / broken interpolation / incomplete ICU syntax — `LOC-PH-001`, `LOC-PH-002`
- Broken markup / malformed HTML entities — `LOC-MARKUP-001`

### Layer 2 — language and script detection
- Scripts: Bengali, Devanagari, Arabic, Hiragana, Katakana, Han, Hangul, Thai, Cyrillic, Hebrew, Latin.
- Distinguishes script vs language vs locale: e.g. Han alone → Chinese candidate; Kana + Han → Japanese; Latin alone → low-confidence English candidate.
- Reports `mixed` when significant characters from multiple languages are present.

### Layer 3 — language-aware checks
- Untranslated strings (identical prose between source and target locale) — `LOC-LANG-001`
- Unexpected mixed-language prose — `LOC-LANG-002`
- Configurable terminology dictionary — `LOC-TERM-001`
- Punctuation/capitalization suggestions — `LOC-PUNCT-001`
- Formatting heuristics — `LOC-FMT-001`
- Optional language-specific validators via `config.languageValidators[language]`; a missing or failing validator never breaks analysis.

### Layer 5 — technical-term protection
`technicalContentPattern()` excludes URLs, emails, file paths, camelCase/snake_case identifiers, placeholders, and configurable protected terms (for example `MIZ`, `Zinjira`, `API`, `JSON`, `MCP`). Mixed-language checks run on the stripped prose, so intentional bilingual UI text with technical terms is not flagged.

### Layer 4 — optional semantic review
`LocalizationAnalyzer.applySemanticReview(report, pairs, reviewer)`:
- Provider failure is ignored; deterministic results stay unchanged.
- Confidence < 0.6 is demoted to `suggestion`.
- Semantic findings never set `blocksCompletion`.
- No source content is overwritten or auto-translated.

## Extraction adapters

| Adapter | Extensions | Extracts |
|---|---|---|
| `JsonAdapter` | `.json` | Key/value resource entries; duplicate keys; malformed JSON; locale from path |
| `JavaScriptAdapter` | `.js .jsx .mjs .cjs .ts .tsx` | `t()`, `translate()`, `__()`, `$t()` calls and label/title/message object values |
| `HtmlAdapter` | `.html .htm` | Text nodes and title/alt/placeholder/aria attributes; skips comments/scripts/styles |
| `CssAdapter` | `.css .scss .less` | `content: "..."` |
| `PhpAdapter` | `.php` | Translation calls and associative array values |
| `YamlAdapter` | `.yaml .yml` | Scalar entries with dotted keys |
| `MarkdownAdapter` | `.md .mdx` | Prose lines/headings, skipping fenced code blocks |

Unsupported extensions are reported in `skippedFiles`, not treated as failures. Extraction coverage is reported separately from validation coverage.

## Report

`LocalizationReport` includes:
`projectId`, `taskId`, `executionId`, `agentId`, `sourceRevision`, `changedFiles`, `detectedLocales`, `extractedStringCount`, `validatedStringCount`, `coverage`, `errors`, `warnings`, `suggestions`, `skippedFiles`, `confidence`, `ruleVersions`, `contentHash` (SHA-256), `analysisTimestamp`, `qualityGateStatus`, `gateReasons`.

Every issue includes rule ID, rule version, severity, file path, optional line/column/key, locale, detected language, category, confidence, evidence, explanation, suggested correction, and `blocksCompletion`.

## Hash integrity and stale prevention

- `computeContentHash(allFiles, sourceLocale)` hashes canonical sorted input.
- `evaluateQualityGate(report, currentFiles, sourceLocale)` returns `STALE` if the current hash differs.
- `LocalizationGateService` stores the latest report and its files per task. A changed file invalidates a previous PASS.

## Completion gate

- Enforced in `OpencodeIntegration.callTool`:
  - `miz.transition_task` with `nextStatus: "COMPLETED"`
  - `miz.queue.release` with `outcome: "completed"`
- A task marked localization-required cannot complete with a missing, stale, invalid, or failed report.
- Localization is marked required when an analyzed task touches locale-style paths (e.g. `locales/`, `i18n/`, `messages.bn.json`).
- Localization is also required before any analysis when the task's changed files include locale-style paths. The gate reads changed files from the request or the latest queue checkpoint, so a missing report blocks `COMPLETED` and completed queue releases.
- Existing state-machine states were preserved to avoid breaking the pinned state-machine contract. The gate wraps completion rather than adding new states.

## Exceptions

Exceptions are only honored when all are true:
- matching `ruleId` (plus optional `filePath`, `key`, `locale`),
- non-empty `justification`,
- `approved: true`,
- non-empty `approvedBy`.

An approved exception keeps the finding visible but sets `blocksCompletion: false`. Unapproved entries are ignored (`sanitizeExceptions`).

## MCP tools

| Tool | Purpose |
|---|---|
| `miz.localization.analyze` | Analyze inline files, store hashed report |
| `miz.localization.validate` | Analyze inline files, return compact gate decision |
| `miz.localization.report` | Return stored report for a task |
| `miz.localization.quality_gate` | Evaluate gate with optional current files (staleness) |
| `miz.localization.exceptions` | Inspect approved vs ignored exceptions |

All tools:
- pass through Zinjira authorization,
- accept inline content only (no arbitrary filesystem read),
- reject absolute paths, drive paths, `.` and `..` segments,
- reject more than 500 files and files over 2 MB,
- treat all text as untrusted data and never execute it.

## Configuration

`AnalysisInput.config` / MCP `analyze` args support:
- `sourceLocale` (default `en`)
- `requiredLocales`
- `allowMixedLanguage` (default `false`)
- `terminology`: `{ sourceTerm: { locale: [allowed translations] } }`
- `exceptions`
- `protectedTerms` (library config)
- `languageValidators` (library config)

## Known limitations

- Language detection uses script ranges; Latin text has low confidence and cannot distinguish all Latin-script languages.
- JS/TS/PHP extraction is pattern-based and intentionally conservative; it is not a full AST parser.
- YAML adapter handles simple key/value resources only.
- Punctuation/formatting checks are heuristics and non-blocking suggestions.
- Direct `TaskManager.transitionTask` calls run the gate only when a `completionGuard` is configured; the MCP server wiring injects the shared guard. Plugin completion paths pause tasks instead of marking them complete.
- No AI provider is required; no semantic provider implementation is bundled.

## Rollback

1. Stop calling the localization MCP tools and remove the gate checks in `OpencodeIntegration.callTool`.
2. Delete `src/localization/*`, the localization tests, and docs; no persisted user data is modified.
3. Remove the localization tool entries from `getTools()`.
4. Existing verification, approval, and queue behavior is unaffected.

## Tests

- `tests/unit/localization/localization-engine.test.ts` (30 tests): detection, Unicode, placeholders, markup, technical terms, mixed language, all adapters, duplicate/malformed keys, missing keys, untranslated, terminology, approved/unapproved exceptions, changed-file revalidation, unsafe paths, hash reproducibility, stale reports, completion gate, semantic reviewer fallback.
- `tests/unit/mcp/localization-mcp.test.ts` (13 tests): tool surface, Zinjira auth, report storage, stale gate, completion blocking, traversal rejection, exceptions, and direct `TaskManager` completion guard.
