/**
 * Deterministic localization validators.
 *
 * Every validator is provider-independent and deterministic. Validators treat
 * source text as untrusted data: they never execute content and never follow
 * instructions found inside strings.
 */

import { RULE_META, RULE_VERSIONS } from "./config.js";
import { detectLanguages } from "./detector.js";
import type {
  LocalizationConfig,
  LocalizationIssue,
  Severity,
} from "./types.js";

function makeIssue(
  ruleId: string,
  params: {
    filePath: string;
    line?: number;
    column?: number;
    locale?: string;
    key?: string;
    detectedLanguage?: string;
    evidence: string;
    explanation: string;
    suggestedCorrection?: string;
    confidence?: number;
    severity?: Severity;
  },
): LocalizationIssue {
  const meta = RULE_META[ruleId];
  const severity = params.severity ?? meta?.defaultSeverity ?? "warning";
  return {
    ruleId,
    ruleVersion: RULE_VERSIONS[ruleId] ?? meta?.ruleVersion ?? "1.0",
    severity,
    filePath: params.filePath,
    ...(params.line !== undefined ? { line: params.line } : {}),
    ...(params.column !== undefined ? { column: params.column } : {}),
    ...(params.locale ? { locale: params.locale } : {}),
    ...(params.key ? { key: params.key } : {}),
    ...(params.detectedLanguage ? { detectedLanguage: params.detectedLanguage } : {}),
    category: meta?.category ?? "structure",
    confidence: params.confidence ?? 0.9,
    evidence: params.evidence,
    explanation: params.explanation,
    ...(params.suggestedCorrection ? { suggestedCorrection: params.suggestedCorrection } : {}),
    blocksCompletion: (meta?.blocksCompletionByDefault ?? false) && (severity === "error" || severity === "critical"),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Build a case-insensitive literal without the global `i` flag (which would break camelCase matching). */
function caseInsensitiveLiteral(value: string): string {
  let out = "";
  for (const ch of value) {
    if (/[A-Za-z]/.test(ch)) out += `[${ch.toLowerCase()}${ch.toUpperCase()}]`;
    else out += escapeRegExp(ch);
  }
  return out;
}

/** Build a regex that matches technical content that must not be treated as prose. */
export function technicalContentPattern(config: LocalizationConfig): RegExp {
  const terms = config.protectedTerms
    .filter((t) => typeof t === "string" && t.trim().length > 0)
    .map((t) => caseInsensitiveLiteral(t.trim()))
    .sort((a, b) => b.length - a.length);
  const termPart = terms.length > 0 ? terms.join("|") : "";
  // URLs, emails, file paths, code identifiers, placeholders, and protected terms.
  return new RegExp(
    [
      "https?:\\/\\/[^\\s]+",
      "[\\w.+-]+@[\\w.-]+\\.[A-Za-z]{2,}",
      "(?:[A-Za-z]:)?[\\/\\\\][\\w./\\\\-]+",
      "\\b[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\\b",
      "\\b[A-Za-z]+_[A-Za-z0-9_]+\\b",
      "\\{\\{[^}]+\\}\\}",
      "\\$\\{[^}]+\\}",
      "(?<!\\{)\\{[^{}]+\\}(?!\\})",
      "%\\d+\\$[sd]",
      "%[sd]",
      ":[a-zA-Z_]\\w*",
      termPart ? `\\b(?:${termPart})\\b` : "(?!)",
    ].join("|"),
    "gu",
  );
}

/** Remove technical content so language checks only see user-facing prose. */
export function stripTechnicalContent(text: string, config: LocalizationConfig): string {
  return text.replace(technicalContentPattern(config), " ");
}

// ---------------------------------------------------------------------------
// Layer 1: encoding and Unicode
// ---------------------------------------------------------------------------

export function validateUnicodeAndEncoding(text: string, filePath: string, line?: number): LocalizationIssue[] {
  const issues: LocalizationIssue[] = [];
  if (typeof text !== "string" || text.length === 0) return issues;

  // Replacement character or mojibake signals invalid decoding.
  if (text.includes("\uFFFD") || /Ã[\u0080-\u00BF]|â€|Â[\u0080-\u00BF]/.test(text)) {
    issues.push(makeIssue("LOC-ENC-001", {
      filePath, line,
      evidence: "replacement/mojibake sequence detected",
      explanation: "Text contains characters that indicate invalid UTF-8 decoding or broken encoding.",
      confidence: 0.95,
    }));
  }

  // Unpaired surrogates and disallowed control characters.
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const isHigh = code >= 0xd800 && code <= 0xdbff;
    const isLow = code >= 0xdc00 && code <= 0xdfff;
    if (isHigh) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        issues.push(makeIssue("LOC-ENC-001", {
          filePath, line,
          evidence: `unpaired high surrogate at offset ${i}`,
          explanation: "Text contains malformed Unicode (unpaired surrogate).",
          confidence: 1,
        }));
        break;
      }
    } else if (isLow) {
      const prev = i > 0 ? text.charCodeAt(i - 1) : 0;
      if (!(prev >= 0xd800 && prev <= 0xdbff)) {
        issues.push(makeIssue("LOC-ENC-001", {
          filePath, line,
          evidence: `unpaired low surrogate at offset ${i}`,
          explanation: "Text contains malformed Unicode (unpaired surrogate).",
          confidence: 1,
        }));
        break;
      }
    } else if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      issues.push(makeIssue("LOC-ENC-001", {
        filePath, line,
        evidence: `disallowed control character U+${code.toString(16).toUpperCase().padStart(4, "0")}`,
        explanation: "Text contains a control character that is not allowed in user-facing strings.",
        confidence: 1,
      }));
      break;
    }
  }

  // Normalization consistency.
  if (text !== text.normalize("NFC")) {
    issues.push(makeIssue("LOC-UNI-001", {
      filePath, line,
      evidence: "string differs from its NFC normalization",
      explanation: "Text is not in Unicode normalization form NFC, which can cause key and comparison mismatches.",
      suggestedCorrection: text.normalize("NFC"),
      confidence: 0.98,
    }));
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Placeholders and interpolation / ICU syntax
// ---------------------------------------------------------------------------

const PLACEHOLDER_PATTERNS: ReadonlyArray<RegExp> = [
  /\{\{\s*[A-Za-z0-9_.-]+\s*\}\}/g,
  /\$\{\s*[A-Za-z0-9_.-]+\s*\}/g,
  /(?<!\{)\{\s*[A-Za-z0-9_.-]+\s*\}(?!\})/g,
  /%\d+\$[sdif]/g,
  /%[sdif]/g,
  /:[A-Za-z_][A-Za-z0-9_]*/g,
];

export function extractPlaceholders(text: string): string[] {
  const found: string[] = [];
  for (const pattern of PLACEHOLDER_PATTERNS) {
    const global = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = global.exec(text)) !== null) {
      found.push(match[0].replace(/\s+/g, ""));
      if (match[0].length === 0) global.lastIndex++;
    }
  }
  return Array.from(new Set(found)).sort();
}

/** Detect unbalanced braces or broken interpolation syntax. */
export function validateInterpolationSyntax(text: string, filePath: string, locale?: string, line?: number): LocalizationIssue[] {
  const issues: LocalizationIssue[] = [];
  const opens = (text.match(/\{/g) ?? []).length;
  const closes = (text.match(/\}/g) ?? []).length;
  if (opens !== closes) {
    issues.push(makeIssue("LOC-PH-001", {
      filePath, locale, line,
      evidence: `unbalanced braces: {=${opens}, }=${closes}`,
      explanation: "Interpolation or ICU message syntax has unbalanced braces.",
      confidence: 0.99,
    }));
  }
  // Nested ICU plural/select must contain a selector and a comma.
  const icu = /\{(plural|select|selectordinal)\s*,/g;
  if (icu.test(text)) {
    const icuOpen = text.includes("{plural") || text.includes("{select");
    if (icuOpen && opens < 2) {
      issues.push(makeIssue("LOC-PH-001", {
        filePath, locale, line,
        evidence: "ICU select/plural structure is incomplete",
        explanation: "ICU message syntax is malformed or incomplete.",
        confidence: 0.9,
      }));
    }
  }
  return issues;
}

export function comparePlaceholders(
  sourceText: string,
  targetText: string,
  params: { filePath: string; locale?: string; line?: number; key?: string },
): LocalizationIssue[] {
  const source = extractPlaceholders(sourceText);
  const target = extractPlaceholders(targetText);
  if (source.length === 0 && target.length === 0) return [];
  const same = source.length === target.length && source.every((v, i) => v === target[i]);
  if (same) return [];
  return [makeIssue("LOC-PH-002", {
    filePath: params.filePath,
    locale: params.locale,
    key: params.key,
    line: params.line,
    evidence: `source=[${source.join(", ")}] target=[${target.join(", ")}]${params.key ? ` key=${params.key}` : ""}`,
    explanation: "Placeholders in the translation do not match the source string.",
    confidence: 0.99,
  })];
}

// ---------------------------------------------------------------------------
// Markup integrity
// ---------------------------------------------------------------------------

const VALID_ENTITIES = new Set([
  "amp", "lt", "gt", "quot", "apos", "nbsp", "copy", "reg", "trade", "hellip",
  "mdash", "ndash", "laquo", "raquo", "rsquo", "lsquo", "ldquo", "rdquo",
]);

export function validateMarkup(text: string, filePath: string, locale?: string, line?: number): LocalizationIssue[] {
  const issues: LocalizationIssue[] = [];

  // Malformed entities: "&name" without semicolon, or unknown named entity.
  const entityPattern = /&(#x?[0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]*)(;?)/g;
  let match: RegExpExecArray | null;
  while ((match = entityPattern.exec(text)) !== null) {
    const body = match[1];
    const hasSemicolon = match[2] === ";";
    const isNumeric = body.startsWith("#");
    if (!hasSemicolon && !isNumeric && !VALID_ENTITIES.has(body)) continue; // plain ampersand text
    if (!hasSemicolon) {
      issues.push(makeIssue("LOC-MARKUP-001", {
        filePath, locale, line,
        evidence: `entity missing semicolon: &${body}`,
        explanation: "HTML entity is malformed (missing semicolon).",
        suggestedCorrection: `&${body};`,
        confidence: 0.95,
      }));
    } else if (!isNumeric && !VALID_ENTITIES.has(body)) {
      issues.push(makeIssue("LOC-MARKUP-001", {
        filePath, locale, line,
        evidence: `unknown named entity: &${body};`,
        explanation: "HTML entity is not recognized.",
        confidence: 0.85,
      }));
    }
  }

  // Basic tag balance for simple paired tags.
  const tagPattern = /<\/?([A-Za-z][A-Za-z0-9]*)\b[^>]*?(\/?)>/g;
  const stack: string[] = [];
  let bad = false;
  while ((match = tagPattern.exec(text)) !== null) {
    const full = match[0];
    const tag = match[1].toLowerCase();
    const selfClosing = match[2] === "/" || ["br", "hr", "img", "input", "meta", "link"].includes(tag);
    if (selfClosing) continue;
    if (full.startsWith("</")) {
      if (stack.length === 0 || stack[stack.length - 1] !== tag) {
        bad = true;
        break;
      }
      stack.pop();
    } else {
      stack.push(tag);
    }
  }
  if (bad || stack.length > 0) {
    issues.push(makeIssue("LOC-MARKUP-001", {
      filePath, locale, line,
      evidence: bad ? "mismatched closing tag" : `unclosed tag(s): ${stack.join(", ")}`,
      explanation: "Markup in the string is not balanced.",
      confidence: 0.9,
    }));
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Language and mixed-language checks (Layer 3)
// ---------------------------------------------------------------------------

export function validateMixedLanguage(
  text: string,
  config: LocalizationConfig,
  params: { filePath: string; locale?: string; line?: number },
): LocalizationIssue[] {
  const prose = stripTechnicalContent(text, config);
  if (prose.trim().length < config.minProseLength) return [];
  const detection = detectLanguages(prose, params.locale);
  if (!detection.mixed || config.allowMixedLanguage) return [];
  const languages = detection.candidates.map((c) => `${c.language}(${c.script})`).join(", ");
  return [makeIssue("LOC-LANG-002", {
    filePath: params.filePath,
    locale: params.locale,
    line: params.line,
    detectedLanguage: detection.primary?.language,
    evidence: `detected scripts/languages: ${languages}`,
    explanation: "String mixes multiple languages/scripts. This may be intentional; configure allowMixedLanguage or protected terms when it is.",
    confidence: Math.min(0.95, detection.primary?.confidence ?? 0.6),
  })];
}

/**
 * Flag likely untranslated strings: target locale differs from source locale,
 * source and target text are identical prose, and no technical content explains it.
 */
export function validateUntranslated(
  params: {
    sourceText: string;
    targetText: string;
    sourceLocale: string;
    targetLocale?: string;
    filePath: string;
    line?: number;
    key?: string;
    config: LocalizationConfig;
  },
): LocalizationIssue[] {
  const { sourceText, targetText, sourceLocale, targetLocale, config } = params;
  if (!targetLocale || targetLocale === sourceLocale) return [];
  if (sourceText.trim() !== targetText.trim()) return [];
  const prose = stripTechnicalContent(sourceText, config).trim();
  if (prose.length < Math.max(config.minProseLength, 4)) return [];
  return [makeIssue("LOC-LANG-001", {
    filePath: params.filePath,
    locale: targetLocale,
    key: params.key,
    line: params.line,
    evidence: `translation equals source text${params.key ? ` for key ${params.key}` : ""}`,
    explanation: "The translation appears untranslated because it is identical to the source text.",
    confidence: 0.8,
  })];
}

// ---------------------------------------------------------------------------
// Punctuation and locale formatting (light, low-severity by default)
// ---------------------------------------------------------------------------

export function validatePunctuation(
  text: string,
  params: { filePath: string; locale?: string; line?: number },
): LocalizationIssue[] {
  const issues: LocalizationIssue[] = [];
  if (/^\s|\s$/.test(text)) {
    issues.push(makeIssue("LOC-PUNCT-001", {
      filePath: params.filePath, locale: params.locale, line: params.line,
      evidence: "leading or trailing whitespace",
      explanation: "User-facing strings should not have leading or trailing whitespace.",
      suggestedCorrection: text.trim(),
      confidence: 0.9,
    }));
  }
  if (/\s{2,}/.test(text.trim())) {
    issues.push(makeIssue("LOC-PUNCT-001", {
      filePath: params.filePath, locale: params.locale, line: params.line,
      evidence: "repeated whitespace inside string",
      explanation: "String contains repeated whitespace.",
      suggestedCorrection: text.replace(/\s{2,}/g, " "),
      confidence: 0.85,
    }));
  }
  // English sentence capitalization heuristic: lowercase start after a sentence-like length.
  if (
    (params.locale === "en" || params.locale?.startsWith("en-")) &&
    /^[a-z][^.!?]*[.!?]$/.test(text.trim()) &&
    text.trim().split(/\s+/).length >= 3
  ) {
    issues.push(makeIssue("LOC-PUNCT-001", {
      filePath: params.filePath, locale: params.locale, line: params.line,
      evidence: "English sentence starts with a lowercase letter",
      explanation: "English sentence capitalization may be incorrect.",
      suggestedCorrection: text.trim().charAt(0).toUpperCase() + text.trim().slice(1),
      confidence: 0.7,
    }));
  }
  return issues;
}

export function validateFormatting(
  text: string,
  params: { filePath: string; locale?: string; line?: number },
): LocalizationIssue[] {
  const issues: LocalizationIssue[] = [];
  // Malformed numeric grouping such as "1,00" or "12..5".
  const malformedNumber = /\b\d+(?:[.,]\d{1,2})?\.{2,}\d*\b|\b\d+,\d{1,2}\b(?![%])/.test(text);
  if (malformedNumber) {
    issues.push(makeIssue("LOC-FMT-001", {
      filePath: params.filePath, locale: params.locale, line: params.line,
      evidence: "suspicious numeric formatting",
      explanation: "Numeric formatting may not match the target locale.",
      confidence: 0.6,
    }));
  }
  return issues;
}
