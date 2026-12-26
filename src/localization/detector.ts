/**
 * Language and script detection for the MIZ Localization Quality Engine.
 *
 * Detection is based on Unicode script ranges plus simple distinguishing rules.
 * It distinguishes script (e.g. Han) from language (e.g. Chinese vs Japanese)
 * and from a caller-supplied locale/region. It does not guess a language for
 * ambiguous scripts on its own and never treats a single script as a language
 * without evidence.
 */

import type { DetectedLanguage, LanguageDetectionResult } from "./types.js";

interface ScriptRange {
  readonly script: string;
  readonly regex: RegExp;
}

// Order matters for shared codepoint ranges: Kana is checked before Han so that
// a string with both is recognized as Japanese. Han-only remains Chinese.
const SCRIPT_RANGES: ReadonlyArray<ScriptRange> = Object.freeze([
  { script: "Bengali", regex: /[\u0980-\u09FF]/gu },
  { script: "Devanagari", regex: /[\u0900-\u097F]/gu },
  { script: "Arabic", regex: /[\u0600-\u06FF\u0750-\u077F]/gu },
  { script: "Hiragana", regex: /[\u3040-\u309F]/gu },
  { script: "Katakana", regex: /[\u30A0-\u30FF\u31F0-\u31FF]/gu },
  { script: "Han", regex: /[\u4E00-\u9FFF\u3400-\u4DBF]/gu },
  { script: "Hangul", regex: /[\uAC00-\uD7AF\u1100-\u11FF]/gu },
  { script: "Thai", regex: /[\u0E00-\u0E7F]/gu },
  { script: "Cyrillic", regex: /[\u0400-\u04FF]/gu },
  { script: "Hebrew", regex: /[\u0590-\u05FF]/gu },
  { script: "Latin", regex: /[A-Za-z\u00C0-\u024F]/gu },
]);

const SCRIPT_TO_LANGUAGE: Readonly<Record<string, { language: string; confidence: number }>> = Object.freeze({
  Bengali: { language: "bn", confidence: 0.95 },
  Devanagari: { language: "hi", confidence: 0.85 },
  Arabic: { language: "ar", confidence: 0.95 },
  Han: { language: "zh", confidence: 0.7 },
  Hiragana: { language: "ja", confidence: 0.95 },
  Katakana: { language: "ja", confidence: 0.95 },
  Hangul: { language: "ko", confidence: 0.95 },
  Thai: { language: "th", confidence: 0.95 },
  Cyrillic: { language: "ru", confidence: 0.6 },
  Hebrew: { language: "he", confidence: 0.95 },
  Latin: { language: "en", confidence: 0.5 },
});

function countMatches(text: string, regex: RegExp): number {
  const global = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : regex.flags + "g");
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = global.exec(text)) !== null) {
    count++;
    if (match[0].length === 0) global.lastIndex++;
  }
  return count;
}

/**
 * Detect script and likely language(s) in a string.
 * Latin script is reported with low confidence because script alone cannot
 * establish language; the caller may combine it with a locale.
 */
export function detectLanguages(text: string, locale?: string): LanguageDetectionResult {
  const input = typeof text === "string" ? text : "";
  const scripts: Array<{ script: string; characters: number }> = [];

  for (const range of SCRIPT_RANGES) {
    const characters = countMatches(input, range.regex);
    if (characters > 0) scripts.push({ script: range.script, characters });
  }

  // Combine Kana + Han into a Japanese signal while keeping Han-only as Chinese.
  const kanaCount =
    (scripts.find((s) => s.script === "Hiragana")?.characters ?? 0) +
    (scripts.find((s) => s.script === "Katakana")?.characters ?? 0);
  const hanCount = scripts.find((s) => s.script === "Han")?.characters ?? 0;

  const candidates: DetectedLanguage[] = [];
  const scriptToChars = new Map(scripts.map((s) => [s.script, s.characters]));

  for (const { script } of scripts) {
    if (script === "Han") {
      if (kanaCount > 0) {
        candidates.push({
          language: "ja",
          script: "Kana+Han",
          locale,
          confidence: Math.min(0.98, 0.8 + kanaCount / (kanaCount + hanCount + 1) * 0.18),
          characters: hanCount + kanaCount,
        });
      } else {
        candidates.push({
          language: "zh",
          script: "Han",
          locale,
          confidence: hanCount >= 2 ? 0.85 : 0.6,
          characters: hanCount,
        });
      }
      continue;
    }
    if (script === "Hiragana" || script === "Katakana") {
      // Already represented by the combined Kana+Han candidate when Han is present.
      if (hanCount > 0) continue;
      candidates.push({
        language: "ja",
        script,
        locale,
        confidence: 0.95,
        characters: scriptToChars.get(script) ?? 0,
      });
      continue;
    }
    const mapping = SCRIPT_TO_LANGUAGE[script];
    if (!mapping) continue;
    candidates.push({
      language: mapping.language,
      script,
      locale,
      confidence: mapping.confidence,
      characters: scriptToChars.get(script) ?? 0,
    });
  }

  candidates.sort((a, b) => b.characters - a.characters || b.confidence - a.confidence);

  // Mixed-language: more than one distinct language with meaningful character counts.
  const totalChars = scripts.reduce((sum, s) => sum + s.characters, 0);
  const significant = candidates.filter((c) => c.characters > 0 && c.characters / Math.max(1, totalChars) >= 0.1);
  const distinctLanguages = new Set(candidates.map((c) => c.language));
  const mixed = distinctLanguages.size > 1 && significant.length > 1;

  return {
    primary: candidates[0] ?? null,
    candidates,
    mixed,
    scripts,
  };
}
