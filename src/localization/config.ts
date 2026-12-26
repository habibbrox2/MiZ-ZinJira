/**
 * MIZ Localization Quality Engine — configuration defaults and rule metadata.
 */

import type {
  LocalizationConfig,
  LocalizationException,
  LocalizationRuleMeta,
} from "./types.js";

export const RULE_VERSIONS: Readonly<Record<string, string>> = Object.freeze({
  "LOC-ENC-001": "1.0",
  "LOC-UNI-001": "1.0",
  "LOC-STR-001": "1.0",
  "LOC-STR-002": "1.0",
  "LOC-STR-003": "1.0",
  "LOC-STR-004": "1.0",
  "LOC-PH-001": "1.0",
  "LOC-PH-002": "1.0",
  "LOC-MARKUP-001": "1.0",
  "LOC-LANG-001": "1.0",
  "LOC-LANG-002": "1.0",
  "LOC-TERM-001": "1.0",
  "LOC-PUNCT-001": "1.0",
  "LOC-FMT-001": "1.0",
  "LOC-SEM-001": "1.0",
});

export const RULE_META: Readonly<Record<string, LocalizationRuleMeta>> = Object.freeze({
  "LOC-ENC-001": {
    ruleId: "LOC-ENC-001", ruleVersion: "1.0", category: "encoding", defaultSeverity: "error",
    blocksCompletionByDefault: true, description: "Malformed Unicode or replacement characters found",
  },
  "LOC-UNI-001": {
    ruleId: "LOC-UNI-001", ruleVersion: "1.0", category: "unicode", defaultSeverity: "error",
    blocksCompletionByDefault: true, description: "Text is not in Unicode normalization form NFC",
  },
  "LOC-STR-001": {
    ruleId: "LOC-STR-001", ruleVersion: "1.0", category: "structure", defaultSeverity: "error",
    blocksCompletionByDefault: true, description: "Invalid or malformed translation resource structure",
  },
  "LOC-STR-002": {
    ruleId: "LOC-STR-002", ruleVersion: "1.0", category: "structure", defaultSeverity: "error",
    blocksCompletionByDefault: true, description: "Duplicate translation key",
  },
  "LOC-STR-003": {
    ruleId: "LOC-STR-003", ruleVersion: "1.0", category: "translation-coverage", defaultSeverity: "error",
    blocksCompletionByDefault: true, description: "Missing translation key for a required locale",
  },
  "LOC-STR-004": {
    ruleId: "LOC-STR-004", ruleVersion: "1.0", category: "structure", defaultSeverity: "warning",
    blocksCompletionByDefault: false, description: "Empty user-facing label or translation value",
  },
  "LOC-PH-001": {
    ruleId: "LOC-PH-001", ruleVersion: "1.0", category: "placeholders", defaultSeverity: "error",
    blocksCompletionByDefault: true, description: "Placeholder mismatch or broken interpolation syntax",
  },
  "LOC-PH-002": {
    ruleId: "LOC-PH-002", ruleVersion: "1.0", category: "placeholders", defaultSeverity: "error",
    blocksCompletionByDefault: true, description: "Different placeholder set between source and translation",
  },
  "LOC-MARKUP-001": {
    ruleId: "LOC-MARKUP-001", ruleVersion: "1.0", category: "markup", defaultSeverity: "error",
    blocksCompletionByDefault: true, description: "Broken markup or malformed HTML entity",
  },
  "LOC-LANG-001": {
    ruleId: "LOC-LANG-001", ruleVersion: "1.0", category: "language-detection", defaultSeverity: "warning",
    blocksCompletionByDefault: false, description: "Untranslated or unexpectedly same-language string",
  },
  "LOC-LANG-002": {
    ruleId: "LOC-LANG-002", ruleVersion: "1.0", category: "mixed-language", defaultSeverity: "warning",
    blocksCompletionByDefault: false, description: "Unexpected mixed-language content",
  },
  "LOC-TERM-001": {
    ruleId: "LOC-TERM-001", ruleVersion: "1.0", category: "terminology", defaultSeverity: "warning",
    blocksCompletionByDefault: false, description: "Inconsistent translated terminology",
  },
  "LOC-PUNCT-001": {
    ruleId: "LOC-PUNCT-001", ruleVersion: "1.0", category: "punctuation", defaultSeverity: "suggestion",
    blocksCompletionByDefault: false, description: "Locale punctuation or capitalization issue",
  },
  "LOC-FMT-001": {
    ruleId: "LOC-FMT-001", ruleVersion: "1.0", category: "formatting", defaultSeverity: "suggestion",
    blocksCompletionByDefault: false, description: "Locale number/date/currency formatting issue",
  },
  "LOC-SEM-001": {
    ruleId: "LOC-SEM-001", ruleVersion: "1.0", category: "semantic", defaultSeverity: "warning",
    blocksCompletionByDefault: false, description: "Semantic translation review finding",
  },
});

export const DEFAULT_PROTECTED_TERMS: ReadonlyArray<string> = Object.freeze([
  "MIZ", "Zinjira", "OpenCode", "Codex", "Claude", "GitHub", "TypeScript", "JavaScript",
  "JSON", "HTML", "CSS", "PHP", "YAML", "Markdown", "MCP", "API", "CLI", "URL", "URLs",
  "SHA-256", "UTF-8", "ICU", "RTL", "LTR", "OpenAI", "Git", "Node.js", "SQL", "Zod",
]);

export const DEFAULT_CONFIG: LocalizationConfig = Object.freeze({
  sourceLocale: "en",
  requiredLocales: [],
  minProseLength: 2,
  allowMixedLanguage: false,
  protectedTerms: DEFAULT_PROTECTED_TERMS,
  terminology: {},
  exceptions: [],
  requireLocalizationForLocaleFiles: true,
  languageValidators: {},
  deterministicOnly: true,
});

export function mergeConfig(partial?: Partial<LocalizationConfig>): LocalizationConfig {
  if (!partial) return { ...DEFAULT_CONFIG };
  return {
    ...DEFAULT_CONFIG,
    ...partial,
    protectedTerms: partial.protectedTerms ?? DEFAULT_CONFIG.protectedTerms,
    terminology: partial.terminology ?? DEFAULT_CONFIG.terminology,
    exceptions: partial.exceptions ?? DEFAULT_CONFIG.exceptions,
    languageValidators: partial.languageValidators ?? DEFAULT_CONFIG.languageValidators,
  };
}

/** Validate an exception list: unapproved or unjustified entries are ignored. */
export function sanitizeExceptions(
  exceptions: ReadonlyArray<LocalizationException> | undefined,
): LocalizationException[] {
  if (!Array.isArray(exceptions)) return [];
  return exceptions.filter(
    (e) =>
      e &&
      typeof e.ruleId === "string" &&
      e.ruleId.trim().length > 0 &&
      typeof e.justification === "string" &&
      e.justification.trim().length > 0 &&
      e.approved === true &&
      typeof e.approvedBy === "string" &&
      e.approvedBy.trim().length > 0,
  );
}
