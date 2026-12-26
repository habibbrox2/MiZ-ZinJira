/**
 * MIZ Localization Quality Engine — analyzer.
 *
 * Orchestrates deterministic extraction and validation, produces a reproducible
 * machine-readable report with a content hash and quality-gate status, and
 * optionally applies an AI semantic reviewer without converting low-confidence
 * findings into hard failures.
 */

import { mergeConfig, RULE_VERSIONS, sanitizeExceptions } from "./config.js";
import { detectLanguages } from "./detector.js";
import { computeContentHash } from "./hash.js";
import { ExtractorRegistry, isSafeRelativePath } from "./adapters.js";
import {
  comparePlaceholders,
  extractPlaceholders,
  stripTechnicalContent,
  validateFormatting,
  validateInterpolationSyntax,
  validateMarkup,
  validateMixedLanguage,
  validatePunctuation,
  validateUnicodeAndEncoding,
  validateUntranslated,
} from "./validators.js";
import { evaluateQualityGate } from "./quality-gate.js";
import { ZINJIRA_AGENT_ID } from "../agents/zinjira/agent-policy.js";
import type {
  AnalysisInput,
  ExtractedString,
  LocalizationConfig,
  LocalizationException,
  LocalizationIssue,
  LocalizationReport,
  SemanticReviewer,
  SkippedFile,
} from "./types.js";

const MAX_FILE_BYTES = 2_000_000;

function applyExceptions(
  issues: LocalizationIssue[],
  exceptions: ReadonlyArray<LocalizationException>,
): LocalizationIssue[] {
  if (exceptions.length === 0) return issues;
  return issues.map((issue) => {
    const match = exceptions.find((ex) => {
      if (ex.ruleId !== issue.ruleId) return false;
      if (ex.filePath && ex.filePath !== issue.filePath) return false;
      if (ex.locale && ex.locale !== issue.locale) return false;
      if (ex.key && ex.key !== issue.key) return false;
      return true;
    });
    // An exception matched. The finding stays visible but cannot block completion.
    return match ? { ...issue, blocksCompletion: false } : issue;
  });
}

function localeOf(string: ExtractedString): string | undefined {
  return string.locale ?? undefined;
}

interface ValidationOutcome {
  issues: LocalizationIssue[];
  validatedCount: number;
}

function validateStrings(
  strings: ReadonlyArray<ExtractedString>,
  config: LocalizationConfig,
  validatedPaths: Set<string>,
): ValidationOutcome {
  const issues: LocalizationIssue[] = [];
  let validatedCount = 0;

  for (const s of strings) {
    if (!isSafeRelativePath(s.filePath)) continue;
    validatedPaths.add(s.filePath);
    validatedCount++;
    const locale = localeOf(s);

    issues.push(...validateUnicodeAndEncoding(s.text, s.filePath, s.line));
    issues.push(
      ...validateInterpolationSyntax(s.text, s.filePath, locale, s.line),
    );
    issues.push(...validateMarkup(s.text, s.filePath, locale, s.line));
    issues.push(...validatePunctuation(s.text, { filePath: s.filePath, locale, line: s.line }));
    issues.push(...validateFormatting(s.text, { filePath: s.filePath, locale, line: s.line }));
    issues.push(...validateMixedLanguage(s.text, config, { filePath: s.filePath, locale, line: s.line }));

    // Empty user-facing label / value.
    if (s.text.trim().length === 0) {
      issues.push({
        ruleId: "LOC-STR-004",
        ruleVersion: RULE_VERSIONS["LOC-STR-004"] ?? "1.0",
        severity: "warning",
        filePath: s.filePath,
        ...(s.line !== undefined ? { line: s.line } : {}),
        ...(locale ? { locale } : {}),
        ...(s.key ? {           ...(s.key ? { key: s.key } : {}),
          evidence: `empty value for key ${s.key}` } : { evidence: "empty string value" }),
        category: "structure",
        confidence: 0.99,
        explanation: "User-facing label or translation value is empty.",
        blocksCompletion: false,
      } as LocalizationIssue);
    }

    // Language-specific adapter (optional). Absence must not break analysis.
    const detection = detectLanguages(stripTechnicalContent(s.text, config) || s.text, locale);
    const language = locale?.split("-")[0] ?? detection.primary?.language;
    const validator = language ? config.languageValidators[language] : undefined;
    if (validator) {
      try {
        issues.push(
          ...validator.validate({
            text: s.text,
            locale,
            filePath: s.filePath,
            line: s.line,
            column: s.column,
            key: s.key,
          }),
        );
      } catch {
        issues.push({
          ruleId: "LOC-STR-001",
          ruleVersion: RULE_VERSIONS["LOC-STR-001"] ?? "1.0",
          severity: "warning",
          filePath: s.filePath,
          ...(s.line !== undefined ? { line: s.line } : {}),
          category: "structure",
          confidence: 0.5,
          evidence: `language validator for "${language}" failed`,
          explanation: "An optional language validator could not run; deterministic validation continued.",
          blocksCompletion: false,
        });
      }
    }
  }
  return { issues, validatedCount };
}

interface CrossCheckContext {
  entriesByKey: Map<string, Map<string, ExtractedString>>;
}

function buildKeyIndex(strings: ReadonlyArray<ExtractedString>): CrossCheckContext {
  const entriesByKey = new Map<string, Map<string, ExtractedString>>();
  for (const s of strings) {
    if (!s.key || !s.isResourceEntry) continue;
    const localeKey = s.locale ?? "";
    if (!entriesByKey.has(s.key)) entriesByKey.set(s.key, new Map());
    const byLocale = entriesByKey.get(s.key)!;
    if (!byLocale.has(localeKey)) byLocale.set(localeKey, s);
  }
  return { entriesByKey };
}

function crossCheck(
  index: CrossCheckContext,
  config: LocalizationConfig,
): LocalizationIssue[] {
  const issues: LocalizationIssue[] = [];
  const sourceLocale = config.sourceLocale;

  for (const [key, byLocale] of index.entriesByKey) {
    const source = byLocale.get(sourceLocale) ?? byLocale.get("");
    if (!source) continue;

    // Missing required locale entries.
    for (const requiredLocale of config.requiredLocales) {
      if (!byLocale.has(requiredLocale)) {
        issues.push({
          ruleId: "LOC-STR-003",
          ruleVersion: RULE_VERSIONS["LOC-STR-003"] ?? "1.0",
          severity: "error",
          filePath: source.filePath,
          ...(source.line !== undefined ? { line: source.line } : {}),
          locale: requiredLocale,
          key,
          category: "translation-coverage",
          confidence: 1,
          evidence: `missing key ${key} for required locale ${requiredLocale}`,
          explanation: "Translation key is missing for a required locale.",
          blocksCompletion: true,
        } as LocalizationIssue);
      }
    }

    for (const [locale, target] of byLocale) {
      if (locale === sourceLocale || locale === "") continue;
      issues.push(
        ...comparePlaceholders(source.text, target.text, {
          filePath: target.filePath,
          locale,
          line: target.line,
          key,
        }),
      );
      issues.push(
        ...validateUntranslated({
          sourceText: source.text,
          targetText: target.text,
          sourceLocale,
          targetLocale: locale,
          filePath: target.filePath,
          line: target.line,
          key,
          config,
        }),
      );
      issues.push(...validateTerminology(source.text, target.text, locale, key, target, config));
    }
  }

  // Terminology consistency across non-keyed entries is not attempted (no source pairing).
  return issues;
}

function validateTerminology(
  sourceText: string,
  targetText: string,
  locale: string,
  key: string,
  target: ExtractedString,
  config: LocalizationConfig,
): LocalizationIssue[] {
  const issues: LocalizationIssue[] = [];
  const localeCode = locale.split("-")[0];
  for (const [sourceTerm, byLocale] of Object.entries(config.terminology)) {
    const allowed = byLocale[locale] ?? byLocale[localeCode];
    if (!allowed || allowed.length === 0) continue;
    const sourceHasTerm = new RegExp(`\\b${sourceTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(sourceText);
    if (!sourceHasTerm) continue;
    const matched = allowed.some((term) => targetText.toLowerCase().includes(term.toLowerCase()));
    if (!matched) {
      issues.push({
        ruleId: "LOC-TERM-001",
        ruleVersion: RULE_VERSIONS["LOC-TERM-001"] ?? "1.0",
        severity: "warning",
        filePath: target.filePath,
        ...(target.line !== undefined ? { line: target.line } : {}),
        locale,
        key,
        category: "terminology",
        confidence: 0.75,
        evidence: `key ${key}: expected one of [${allowed.join(", ")}] for source term "${sourceTerm}"`,
        explanation: "Translated terminology does not match the configured terminology dictionary.",
        blocksCompletion: false,
      } as LocalizationIssue);
    }
  }
  return issues;
}

export interface AnalyzerDependencies {
  readonly extractorRegistry?: ExtractorRegistry;
}

export class LocalizationAnalyzer {
  private readonly extractors: ExtractorRegistry;

  constructor(deps: AnalyzerDependencies = {}) {
    this.extractors = deps.extractorRegistry ?? new ExtractorRegistry();
  }

  /**
   * Run deterministic localization analysis and produce a report.
   * Only changed files are analyzed when `input.changedFiles` is supplied.
   */
  analyze(input: AnalysisInput): LocalizationReport {
    const baseConfig = mergeConfig(input.config);
    const config: LocalizationConfig = {
      ...baseConfig,
      exceptions: sanitizeExceptions(input.config?.exceptions),
    };

    const allFiles = Array.isArray(input.files) ? input.files : [];
    const changedSet = input.changedFiles ? new Set(input.changedFiles.map((f) => f.replace(/\\/g, "/"))) : null;
    const selectedFiles = changedSet
      ? allFiles.filter((f) => changedSet.has(f.path.replace(/\\/g, "/")))
      : allFiles;

    const contentHash = computeContentHash(allFiles, config.sourceLocale);
    const skipped: SkippedFile[] = [];
    const extracted: ExtractedString[] = [];
    const duplicateIssues: LocalizationIssue[] = [];
    const malformedIssues: LocalizationIssue[] = [];

    for (const file of selectedFiles) {
      if (!isSafeRelativePath(file.path)) {
        skipped.push({ path: String(file.path ?? ""), reason: "Unsafe file path (absolute or traversal)" });
        continue;
      }
      if (typeof file.content !== "string") {
        skipped.push({ path: file.path, reason: "File content is not a string" });
        continue;
      }
      if (Buffer.byteLength(file.content, "utf8") > MAX_FILE_BYTES) {
        skipped.push({ path: file.path, reason: `File exceeds ${MAX_FILE_BYTES} byte analysis limit` });
        continue;
      }
      const result = this.extractors.extract(file);
      skipped.push(...result.skipped);
      extracted.push(...result.strings);
      for (const dup of result.duplicateKeys) {
        duplicateIssues.push({
          ruleId: "LOC-STR-002",
          ruleVersion: RULE_VERSIONS["LOC-STR-002"] ?? "1.0",
          severity: "error",
          filePath: dup.filePath,
          ...(dup.line !== undefined ? { line: dup.line } : {}),
          category: "structure",
          confidence: 1,
          evidence: `duplicate key "${dup.key}"`,
          explanation: "Translation resource contains a duplicate key; the later value silently overwrites the earlier one.",
          blocksCompletion: true,
        } as LocalizationIssue);
      }
      for (const bad of result.malformed) {
        malformedIssues.push({
          ruleId: "LOC-STR-001",
          ruleVersion: RULE_VERSIONS["LOC-STR-001"] ?? "1.0",
          severity: "error",
          filePath: bad.filePath,
          ...(bad.line !== undefined ? { line: bad.line } : {}),
          category: "structure",
          confidence: 1,
          evidence: bad.reason,
          explanation: "Translation resource structure is malformed.",
          blocksCompletion: true,
        } as LocalizationIssue);
      }
    }

    const validatedPaths = new Set<string>();
    const validation = validateStrings(extracted, config, validatedPaths);
    const keyIndex = buildKeyIndex(extracted);
    const crossIssues = crossCheck(keyIndex, config);

    const rawIssues: LocalizationIssue[] = [
      ...malformedIssues,
      ...duplicateIssues,
      ...validation.issues,
      ...crossIssues,
    ];
    const issues = applyExceptions(rawIssues, config.exceptions);

    const errors = issues.filter((i) => i.severity === "error" || i.severity === "critical");
    const warnings = issues.filter((i) => i.severity === "warning");
    const suggestions = issues.filter((i) => i.severity === "suggestion" || i.severity === "information");

    // Detected locales: explicit locale metadata or primary detected language.
    const localeSet = new Set<string>();
    for (const s of extracted) {
      if (s.locale) localeSet.add(s.locale);
      const detection = detectLanguages(s.text, s.locale);
      if (detection.primary && detection.primary.confidence >= 0.6) localeSet.add(detection.primary.language);
    }

    const extractedStringCount = extracted.length;
    const validatedStringCount = validation.validatedCount;
    const coverage = extractedStringCount === 0 ? 1 : Math.round((validatedStringCount / extractedStringCount) * 1000) / 1000;
    const blockingCount = errors.filter((i) => i.blocksCompletion).length;
    const confidence = Math.max(
      0,
      Math.min(1, Math.round((coverage * (1 - Math.min(0.5, blockingCount * 0.05 + warnings.length * 0.01))) * 100) / 100),
    );

    const ruleVersions = Object.entries(RULE_VERSIONS)
      .map(([ruleId, ruleVersion]) => ({ ruleId, ruleVersion }))
      .sort((a, b) => a.ruleId.localeCompare(b.ruleId));

    const baseReport: LocalizationReport = {
      reportVersion: "1.0",
      projectId: input.projectId,
      taskId: input.taskId,
      ...(input.executionId ? { executionId: input.executionId } : {}),
      agentId: input.agentId ?? ZINJIRA_AGENT_ID,
      ...(input.sourceRevision ? { sourceRevision: input.sourceRevision } : {}),
      changedFiles: selectedFiles.map((f) => f.path),
      detectedLocales: Array.from(localeSet).sort(),
      extractedStringCount,
      validatedStringCount,
      coverage,
      errors,
      warnings,
      suggestions,
      skippedFiles: skipped,
      confidence,
      ruleVersions,
      contentHash,
      analysisTimestamp: new Date().toISOString(),
      qualityGateStatus: "PASS",
      gateReasons: [],
    };

    // Compute gate status against the report body before freezing it.
    const draft: LocalizationReport = { ...baseReport };
    const gate = evaluateQualityGate(draft, allFiles, config.sourceLocale);
    const qualityGateStatus =
      gate.status === "STALE" ? "FAIL" : gate.status === "PASS" || gate.status === "FAIL" || gate.status === "INVALID" ? gate.status : "FAIL";

    return {
      ...baseReport,
      qualityGateStatus,
      gateReasons: gate.reasons,
    };
  }

  /**
   * Apply an optional AI-backed semantic review to an existing report.
   * Low-confidence findings are demoted to suggestions and never become hard
   * failures. Semantic findings never overwrite or auto-translate content.
   */
  async applySemanticReview(
    report: LocalizationReport,
    pairs: ReadonlyArray<{
      sourceText: string;
      translatedText: string;
      sourceLocale?: string;
      targetLocale?: string;
      key?: string;
      filePath: string;
    }>,
    reviewer: SemanticReviewer,
  ): Promise<LocalizationReport> {
    const semanticIssues: LocalizationIssue[] = [];
    for (const pair of pairs) {
      let findings: import("./types.js").SemanticReviewFinding[];
      try {
        findings = await reviewer.review(pair);
      } catch {
        // AI unavailability must not break deterministic validation.
        continue;
      }
      for (const finding of findings ?? []) {
        const confidence = typeof finding.confidence === "number" ? Math.max(0, Math.min(1, finding.confidence)) : 0;
        // Uncertainty must not become a hard failure.
        const severity = confidence < 0.6 ? "suggestion" : finding.severity;
        semanticIssues.push({
          ruleId: finding.ruleId || "LOC-SEM-001",
          ruleVersion: RULE_VERSIONS["LOC-SEM-001"] ?? "1.0",
          severity,
          filePath: finding.filePath || pair.filePath,
          ...(pair.key || finding.key ? { key: pair.key ?? finding.key } : {}),
          ...(finding.locale ? { locale: finding.locale } : {}),
          category: "semantic",
          confidence,
          evidence: finding.evidence,
          explanation: finding.explanation,
          ...(finding.suggestedCorrection ? { suggestedCorrection: finding.suggestedCorrection } : {}),
          // Semantic findings never block completion by default.
          blocksCompletion: false,
        });
      }
    }
    if (semanticIssues.length === 0) return report;
    const all = [...report.errors, ...report.warnings, ...report.suggestions, ...semanticIssues];
    const errors = all.filter((i) => i.severity === "error" || i.severity === "critical");
    const warnings = all.filter((i) => i.severity === "warning");
    const suggestions = all.filter((i) => i.severity === "suggestion" || i.severity === "information");
    const ruleVersions = Object.entries(RULE_VERSIONS)
      .map(([ruleId, ruleVersion]) => ({ ruleId, ruleVersion }))
      .sort((a, b) => a.ruleId.localeCompare(b.ruleId));
    return {
      ...report,
      errors,
      warnings,
      suggestions,
      ruleVersions,
      // Semantic findings never block; preserve deterministic gate status.
    };
  }
}

export { extractPlaceholders };
