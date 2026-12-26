/**
 * MIZ Localization Quality Engine — shared types.
 *
 * Language-agnostic, provider-independent types for deterministic structural
 * validation, language/script detection, language-aware checks, and an optional
 * semantic review layer.
 */

export type Severity = "critical" | "error" | "warning" | "suggestion" | "information";

export type LocalizationCategory =
  | "structure"
  | "encoding"
  | "unicode"
  | "placeholders"
  | "markup"
  | "translation-coverage"
  | "language-detection"
  | "mixed-language"
  | "terminology"
  | "punctuation"
  | "formatting"
  | "locale"
  | "semantic";

export interface LocalizationRuleMeta {
  readonly ruleId: string;
  readonly ruleVersion: string;
  readonly category: LocalizationCategory;
  readonly defaultSeverity: Severity;
  readonly blocksCompletionByDefault: boolean;
  readonly description: string;
}

export interface LocalizationIssue {
  readonly ruleId: string;
  readonly ruleVersion: string;
  readonly severity: Severity;
  readonly filePath: string;
  readonly line?: number;
  readonly column?: number;
  readonly locale?: string;
  /** Translation key when the issue belongs to a resource entry. */
  readonly key?: string;
  readonly detectedLanguage?: string;
  readonly category: LocalizationCategory;
  readonly confidence: number;
  readonly evidence: string;
  readonly explanation: string;
  /** Suggested correction, when a deterministic suggestion is available. */
  readonly suggestedCorrection?: string;
  /** True when this issue blocks completion unless an approved exception applies. */
  readonly blocksCompletion: boolean;
}

/** A single user-facing string extracted from a source file or resource. */
export interface ExtractedString {
  readonly key?: string;
  readonly text: string;
  readonly filePath: string;
  readonly locale?: string;
  readonly line?: number;
  readonly column?: number;
  /** True when the string is known to be a translation resource entry. */
  readonly isResourceEntry: boolean;
}

export interface SourceFileInput {
  /** Path relative to the analyzed project root. Absolute paths and traversal are rejected. */
  readonly path: string;
  readonly content: string;
  /** Optional BCP-47-like locale, e.g. "en", "bn", "ar", "ja". */
  readonly locale?: string;
}

export interface AnalysisInput {
  readonly projectId: string;
  readonly taskId: string;
  readonly executionId?: string;
  readonly agentId?: string;
  readonly sourceRevision?: string;
  /** Source locale of the baseline strings; used for placeholder/key comparisons. */
  readonly sourceLocale?: string;
  readonly files: ReadonlyArray<SourceFileInput>;
  /** When set, only these changed files are revalidated. */
  readonly changedFiles?: ReadonlyArray<string>;
  /** Optional project rule configuration. */
  readonly config?: Partial<LocalizationConfig>;
}

export interface ExtractionResult {
  readonly strings: ExtractedString[];
  readonly skipped: SkippedFile[];
  readonly duplicateKeys: DuplicateKeyIssue[];
  readonly malformed: MalformedResourceIssue[];
}

export interface SkippedFile {
  readonly path: string;
  readonly reason: string;
}

export interface DuplicateKeyIssue {
  readonly filePath: string;
  readonly key: string;
  readonly line?: number;
}

export interface MalformedResourceIssue {
  readonly filePath: string;
  readonly reason: string;
  readonly line?: number;
}

export interface ExtractorAdapter {
  readonly id: string;
  readonly extensions: ReadonlyArray<string>;
  /** Returns null when the adapter does not handle this path. */
  extract(file: SourceFileInput): ExtractionResult | null;
}

export interface LanguageValidationAdapter {
  readonly language: string;
  /** Returns issues for a single extracted string. Must be deterministic. */
  validate(input: {
    text: string;
    locale?: string;
    filePath: string;
    line?: number;
    column?: number;
    key?: string;
  }): LocalizationIssue[];
}

export interface DetectedLanguage {
  readonly language: string;
  readonly script: string;
  readonly locale?: string;
  readonly confidence: number;
  readonly characters: number;
}

export interface LanguageDetectionResult {
  readonly primary: DetectedLanguage | null;
  readonly candidates: DetectedLanguage[];
  readonly mixed: boolean;
  readonly scripts: ReadonlyArray<{ script: string; characters: number }>;
}

export interface LocalizationException {
  readonly ruleId: string;
  readonly filePath?: string;
  readonly key?: string;
  readonly locale?: string;
  readonly justification: string;
  readonly scope?: string;
  /** Exceptions must be explicitly approved; unapproved entries are ignored. */
  readonly approved: boolean;
  readonly approvedBy?: string;
}

export interface LocalizationConfig {
  /** Locale of the baseline/source strings. */
  readonly sourceLocale: string;
  /** Locales that must be present when translation resources exist. */
  readonly requiredLocales: ReadonlyArray<string>;
  /** Strings at or below this length are not treated as prose. */
  readonly minProseLength: number;
  /** Allow intentional bilingual/mixed-language strings. */
  readonly allowMixedLanguage: boolean;
  /** Extra allowed technical terms that must not trigger language/terminology findings. */
  readonly protectedTerms: ReadonlyArray<string>;
  /** Terminology dictionary: source term -> allowed translations (per locale). */
  readonly terminology: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>>;
  /** Approved or requested exceptions. */
  readonly exceptions: ReadonlyArray<LocalizationException>;
  /** When true, localization is required for tasks touching locale files. */
  readonly requireLocalizationForLocaleFiles: boolean;
  /** Language validator adapters keyed by language code. */
  readonly languageValidators: Readonly<Record<string, LanguageValidationAdapter>>;
  /** Deterministic-only mode. AI semantic review is not called here. */
  readonly deterministicOnly: boolean;
}

export interface SemanticReviewFinding {
  readonly ruleId: string;
  readonly severity: Severity;
  readonly confidence: number;
  readonly filePath: string;
  readonly key?: string;
  readonly locale?: string;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestedCorrection?: string;
}

/** Optional AI-backed semantic reviewer. Must never hard-fail on low confidence. */
export interface SemanticReviewer {
  review(input: {
    sourceText: string;
    translatedText: string;
    sourceLocale?: string;
    targetLocale?: string;
    key?: string;
    filePath: string;
  }): Promise<SemanticReviewFinding[]>;
}

export interface RuleVersionEntry {
  readonly ruleId: string;
  readonly ruleVersion: string;
}

export type QualityGateStatus = "PASS" | "FAIL" | "INVALID" | "STALE";

export interface LocalizationReport {
  readonly reportVersion: "1.0";
  readonly projectId: string;
  readonly taskId: string;
  readonly executionId?: string;
  readonly agentId?: string;
  readonly sourceRevision?: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly detectedLocales: ReadonlyArray<string>;
  readonly extractedStringCount: number;
  readonly validatedStringCount: number;
  /** validatedStringCount / extractedStringCount, or 1 when nothing was extracted. */
  readonly coverage: number;
  readonly errors: ReadonlyArray<LocalizationIssue>;
  readonly warnings: ReadonlyArray<LocalizationIssue>;
  readonly suggestions: ReadonlyArray<LocalizationIssue>;
  readonly skippedFiles: ReadonlyArray<SkippedFile>;
  readonly confidence: number;
  readonly ruleVersions: ReadonlyArray<RuleVersionEntry>;
  /** SHA-256 of the canonical source input that was analyzed. */
  readonly contentHash: string;
  readonly analysisTimestamp: string;
  readonly qualityGateStatus: QualityGateStatus;
  readonly gateReasons: ReadonlyArray<string>;
}

export interface QualityGateResult {
  readonly status: QualityGateStatus;
  readonly allowed: boolean;
  readonly reasons: ReadonlyArray<string>;
  readonly blockingIssues: ReadonlyArray<LocalizationIssue>;
  readonly stale: boolean;
}
