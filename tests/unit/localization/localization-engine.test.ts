/**
 * Unit tests for the MIZ Localization Quality Engine.
 */

import { describe, it, expect } from "vitest";
import { detectLanguages } from "../../../src/localization/detector.js";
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
} from "../../../src/localization/validators.js";
import {
  CssAdapter,
  ExtractorRegistry,
  HtmlAdapter,
  JavaScriptAdapter,
  JsonAdapter,
  MarkdownAdapter,
  PhpAdapter,
  YamlAdapter,
  isSafeRelativePath,
} from "../../../src/localization/adapters.js";
import { LocalizationAnalyzer } from "../../../src/localization/analyzer.js";
import {
  LocalizationGateService,
  evaluateQualityGate,
  isLocalizationRequired,
} from "../../../src/localization/quality-gate.js";
import { computeContentHash } from "../../../src/localization/hash.js";
import { mergeConfig, RULE_VERSIONS, sanitizeExceptions } from "../../../src/localization/config.js";
import type { SourceFileInput } from "../../../src/localization/types.js";

const analyzer = new LocalizationAnalyzer();

const baseInput = {
  projectId: "proj_1",
  taskId: "task_1",
  executionId: "exec_1",
  sourceRevision: "abc123",
};

const resources = (files: SourceFileInput[]) => ({
  ...baseInput,
  files,
  config: { sourceLocale: "en", requiredLocales: ["bn"] },
});

describe("language and script detection", () => {
  it("detects Bengali, Hindi, Arabic, Chinese, and Japanese", () => {
    expect(detectLanguages("হ্যালো বিশ্ব").primary?.language).toBe("bn");
    expect(detectLanguages("नमस्ते दुनिया").primary?.language).toBe("hi");
    expect(detectLanguages("مرحبا بالعالم").primary?.language).toBe("ar");
    expect(detectLanguages("你好世界").primary?.language).toBe("zh");
    expect(detectLanguages("こんにちは世界").primary?.language).toBe("ja");
  });

  it("detects English with lower confidence because Latin script alone is ambiguous", () => {
    const result = detectLanguages("Hello world");
    expect(result.primary?.language).toBe("en");
    expect(result.primary?.script).toBe("Latin");
    expect(result.primary?.confidence).toBeLessThan(0.8);
    expect(result.mixed).toBe(false);
  });

  it("detects mixed-language text across scripts", () => {
    const result = detectLanguages("Save ফাইল করুন");
    expect(result.mixed).toBe(true);
    expect(result.candidates.map((c) => c.language)).toEqual(expect.arrayContaining(["bn", "en"]));
  });

  it("does not treat a single script as mixed", () => {
    expect(detectLanguages("এটি একটি বাক্য").mixed).toBe(false);
  });
});

describe("deterministic structural validation", () => {
  it("flags replacement characters, mojibake, unpaired surrogates, control chars, and non-NFC text", () => {
    const rules = (text: string) => validateUnicodeAndEncoding(text, "a.txt").map((i) => i.ruleId);
    expect(rules("broken \uFFFD text")).toContain("LOC-ENC-001");
    expect(rules("mojibake Ã©")).toContain("LOC-ENC-001");
    expect(rules("bad \uD800 surrogate")).toContain("LOC-ENC-001");
    expect(rules("control \u0007 char")).toContain("LOC-ENC-001");
    // "é" as decomposed e + combining acute is not NFC.
    expect(rules("e\u0301")).toContain("LOC-UNI-001");
    expect(rules("clean text")).toEqual([]);
  });

  it("extracts and compares placeholders including ICU and printf forms", () => {
    expect(extractPlaceholders("Hello {{name}} and {count} %s %1$d")).toEqual(
      expect.arrayContaining(["{count}", "%1$d", "%s", "{{name}}"]),
    );
    const mismatch = comparePlaceholders("Hello {name}", "হ্যালো {নাম}", {
      filePath: "locales/bn.json", locale: "bn", key: "greeting",
    });
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0].ruleId).toBe("LOC-PH-002");
    expect(mismatch[0].key).toBe("greeting");
    const same = comparePlaceholders("Hello {name}", "হ্যালো {name}", { filePath: "locales/bn.json", locale: "bn" });
    expect(same).toEqual([]);
  });

  it("flags unbalanced interpolation braces", () => {
    expect(validateInterpolationSyntax("Hello {{name}", "a.json", "en")[0]?.ruleId).toBe("LOC-PH-001");
    expect(validateInterpolationSyntax("Hello {name}", "a.json", "en")).toEqual([]);
  });

  it("flags broken markup and malformed entities but ignores plain ampersands", () => {
    expect(validateMarkup("Hello <b>world", "a.html")[0]?.ruleId).toBe("LOC-MARKUP-001");
    expect(validateMarkup("Tom &amp Jerry", "a.html")[0]?.ruleId).toBe("LOC-MARKUP-001");
    expect(validateMarkup("Tom & Jerry", "a.html")).toEqual([]);
    expect(validateMarkup("<b>ok</b> &amp; fine", "a.html")).toEqual([]);
  });

  it("does not flag protected technical terms as mixed language", () => {
    const config = mergeConfig();
    const prose = stripTechnicalContent("MIZ API https://example.com {{name}} ব্যবহার করুন", config);
    expect(prose).not.toContain("MIZ");
    expect(prose).not.toContain("API");
    expect(prose).not.toContain("https://example.com");
    expect(validateMixedLanguage("MIZ API ব্যবহার করুন", config, { filePath: "locales/bn.json", locale: "bn" })).toEqual([]);
  });

  it("flags genuine mixed-language prose when mixed language is not allowed", () => {
    const config = mergeConfig();
    const issues = validateMixedLanguage("Save the ফাইল করুন", config, { filePath: "locales/bn.json", locale: "bn" });
    expect(issues[0]?.ruleId).toBe("LOC-LANG-002");
    const allowed = validateMixedLanguage("Save the ফাইল করুন", mergeConfig({ allowMixedLanguage: true }), { filePath: "locales/bn.json", locale: "bn" });
    expect(allowed).toEqual([]);
  });

  it("reports punctuation and formatting issues at low severity", () => {
    expect(validatePunctuation(" leading", { filePath: "a.json" })[0]?.severity).toBe("suggestion");
    expect(validatePunctuation("this is a test.", { filePath: "a.json", locale: "en" })[0]?.ruleId).toBe("LOC-PUNCT-001");
    expect(validateFormatting("value 1,00", { filePath: "a.json" })[0]?.ruleId).toBe("LOC-FMT-001");
  });
});

describe("extraction adapters", () => {
  it("rejects unsafe paths", () => {
    expect(isSafeRelativePath("locales/en.json")).toBe(true);
    expect(isSafeRelativePath("../secret.json")).toBe(false);
    expect(isSafeRelativePath("/etc/passwd")).toBe(false);
    expect(isSafeRelativePath("C:/secret.json")).toBe(false);
    expect(isSafeRelativePath("locales/./en.json")).toBe(false);
  });

  it("extracts JSON resources with locale and duplicate keys", () => {
    const adapter = new JsonAdapter();
    const result = adapter.extract({ path: "locales/bn.json", content: '{"hello":"হ্যালো","hello":"নমস্কার"}' });
    expect(result.strings).toHaveLength(1);
    expect(result.strings[0].locale).toBe("bn");
    expect(result.duplicateKeys[0].key).toBe("hello");
  });

  it("reports malformed JSON resources", () => {
    const result = new JsonAdapter().extract({ path: "locales/en.json", content: '{"hello":' });
    expect(result.malformed).toHaveLength(1);
  });

  it("extracts JS/TS i18n calls", () => {
    const result = new JavaScriptAdapter().extract({
      path: "src/ui.ts",
      content: 'const x = t("save", "Save changes"); const y = { label: "Cancel" };',
    });
    expect(result.strings.map((s) => s.text)).toEqual(expect.arrayContaining(["Save changes", "Cancel"]));
  });

  it("extracts HTML text nodes and user-facing attributes, skipping scripts", () => {
    const result = new HtmlAdapter().extract({
      path: "index.html",
      content: '<button title="Save">Save</button><script>const x = "ignored";</script><img alt="Logo">',
    });
    const texts = result.strings.map((s) => s.text);
    expect(texts).toEqual(expect.arrayContaining(["Save", "Logo"]));
    expect(texts).not.toContain("ignored");
  });

  it("extracts CSS content values, PHP strings, YAML entries, and Markdown prose", () => {
    expect(new CssAdapter().extract({ path: "a.css", content: '.a::before{content:"Hi";}' }).strings[0].text).toBe("Hi");
    expect(new PhpAdapter().extract({ path: "a.php", content: '<?php echo __("Hello"); ?>' }).strings[0].text).toBe("Hello");
    const yaml = new YamlAdapter().extract({ path: "locales/en.yaml", content: "title: Hello\nnested:\n  label: World\n" });
    expect(yaml.strings.map((s) => s.key)).toEqual(expect.arrayContaining(["title", "nested.label"]));
    const md = new MarkdownAdapter().extract({ path: "README.md", content: "# Heading\n\n```\ncode\n```\nBody text\n" });
    expect(md.strings.map((s) => s.text)).toEqual(["Heading", "Body text"]);
  });

  it("reports files with no adapter as skipped, not failed", () => {
    const registry = new ExtractorRegistry();
    const result = registry.extract({ path: "binary.bin", content: "x" });
    expect(result.strings).toEqual([]);
    expect(result.skipped[0].reason).toContain("No extraction adapter");
  });
});

describe("analyzer, reports, and quality gate", () => {
  it("produces a passing report for a correct English/Bengali resource pair", () => {
    const report = analyzer.analyze(resources([
      { path: "locales/en.json", content: '{"greeting":"Hello {{name}}"}' },
      { path: "locales/bn.json", content: '{"greeting":"হ্যালো {{name}}"}' },
    ]));
    expect(report.qualityGateStatus).toBe("PASS");
    expect(report.errors).toEqual([]);
    expect(report.extractedStringCount).toBe(2);
    expect(report.validatedStringCount).toBe(2);
    expect(report.coverage).toBe(1);
    expect(report.detectedLocales).toEqual(expect.arrayContaining(["bn", "en"]));
    expect(report.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(report.ruleVersions.length).toBeGreaterThan(0);
    expect(report.agentId).toBe("zinjira");
  });

  it("fails the gate on missing translation keys and placeholder mismatch", () => {
    const missing = analyzer.analyze(resources([
      { path: "locales/en.json", content: '{"greeting":"Hello","extra":"Extra"}' },
      { path: "locales/bn.json", content: '{"greeting":"হ্যালো"}' },
    ]));
    expect(missing.qualityGateStatus).toBe("FAIL");
    expect(missing.errors.some((e) => e.ruleId === "LOC-STR-003" && e.key === "extra")).toBe(true);

    const mismatch = analyzer.analyze(resources([
      { path: "locales/en.json", content: '{"greeting":"Hello {{name}}"}' },
      { path: "locales/bn.json", content: '{"greeting":"হ্যালো {{নাম}}"}' },
    ]));
    expect(mismatch.errors.some((e) => e.ruleId === "LOC-PH-002")).toBe(true);
    expect(mismatch.qualityGateStatus).toBe("FAIL");
  });

  it("detects duplicate keys, malformed resources, empty labels, and untranslated strings", () => {
    const dup = analyzer.analyze(resources([
      { path: "locales/en.json", content: '{"a":"One","a":"Two"}' },
      { path: "locales/bn.json", content: '{"a":"এক"}' },
    ]));
    expect(dup.errors.some((e) => e.ruleId === "LOC-STR-002")).toBe(true);

    const malformed = analyzer.analyze(resources([
      { path: "locales/en.json", content: '{"a":' },
      { path: "locales/bn.json", content: '{"a":"এক"}' },
    ]));
    expect(malformed.errors.some((e) => e.ruleId === "LOC-STR-001")).toBe(true);

    const empty = analyzer.analyze(resources([
      { path: "locales/en.json", content: '{"a":"Hello","b":""}' },
      { path: "locales/bn.json", content: '{"a":"হ্যালো","b":"খালি"}' },
    ]));
    expect(empty.warnings.some((w) => w.ruleId === "LOC-STR-004")).toBe(true);

    const untranslated = analyzer.analyze(resources([
      { path: "locales/en.json", content: '{"a":"Save changes"}' },
      { path: "locales/bn.json", content: '{"a":"Save changes"}' },
    ]));
    expect(untranslated.warnings.some((w) => w.ruleId === "LOC-LANG-001")).toBe(true);
  });

  it("runs territory and terminology checks and reports them as non-blocking warnings", () => {
    const report = analyzer.analyze({
      ...baseInput,
      files: [
        { path: "locales/en.json", content: '{"save":"Save file"}' },
        { path: "locales/bn.json", content: '{"save":"ফাইল সংরক্ষণ"}' },
      ],
      config: {
        sourceLocale: "en",
        requiredLocales: ["bn"],
        terminology: { file: { bn: ["ফাইল"] } },
      },
    });
    // Terminology matches ("ফাইল"), so no terminology issue is expected.
    expect(report.warnings.some((w) => w.ruleId === "LOC-TERM-001")).toBe(false);

    const mismatch = analyzer.analyze({
      ...baseInput,
      files: [
        { path: "locales/en.json", content: '{"save":"Save file"}' },
        { path: "locales/bn.json", content: '{"save":"সংরক্ষণ করুন"}' },
      ],
      config: { sourceLocale: "en", terminology: { file: { bn: ["ফাইল"] } } },
    });
    expect(mismatch.warnings.some((w) => w.ruleId === "LOC-TERM-001")).toBe(true);
    expect(mismatch.qualityGateStatus).toBe("PASS");
  });

  it("supports approved exceptions and ignores unapproved or unjustified exceptions", () => {
    const files = [
      { path: "locales/en.json", content: '{"greeting":"Hello {{name}}"}' },
      { path: "locales/bn.json", content: '{"greeting":"হ্যালো"}' },
    ];
    const withoutException = analyzer.analyze({
      ...baseInput, files, config: { sourceLocale: "en", requiredLocales: ["bn"] },
    });
    expect(withoutException.qualityGateStatus).toBe("FAIL");

    const withApproved = analyzer.analyze({
      ...baseInput, files,
      config: {
        sourceLocale: "en", requiredLocales: ["bn"],
        exceptions: [{
          ruleId: "LOC-PH-002", key: "greeting", justification: "Placeholder intentionally removed",
          approved: true, approvedBy: "user_1", scope: "locales/bn.json",
        }],
      },
    });
    expect(withApproved.qualityGateStatus).toBe("PASS");
    // The finding remains visible, but it no longer blocks completion.
    expect(withApproved.errors.some((e) => e.ruleId === "LOC-PH-002" && e.blocksCompletion === false)).toBe(true);

    const unapproved = sanitizeExceptions([
      { ruleId: "LOC-PH-002", justification: "not approved", approved: false },
      { ruleId: "LOC-PH-002", justification: "", approved: true, approvedBy: "user_1" },
      { ruleId: "LOC-PH-002", justification: "no approver", approved: true },
    ]);
    expect(unapproved).toEqual([]);
  });

  it("revalidates only changed files while binding the report to full content", () => {
    const files = [
      { path: "locales/en.json", content: '{"a":"Hello {{name}}","b":"Bye"}' },
      { path: "locales/bn.json", content: '{"a":"হ্যালো {{name}}","b":"বিদায়"}' },
    ];
    const full = analyzer.analyze({ ...baseInput, files, config: { sourceLocale: "en", requiredLocales: ["bn"] } });
    const partial = analyzer.analyze({
      ...baseInput, files, changedFiles: ["locales/bn.json"],
      config: { sourceLocale: "en", requiredLocales: ["bn"] },
    });
    expect(partial.changedFiles).toEqual(["locales/bn.json"]);
    expect(partial.validatedStringCount).toBe(2);
    expect(partial.extractedStringCount).toBe(2);
    // Full content hash is unchanged because the full file set is the same.
    expect(partial.contentHash).toBe(full.contentHash);
  });

  it("skips unsafe and oversized files with reasons instead of reading them", () => {
    const report = analyzer.analyze({
      ...baseInput,
      files: [
        { path: "../outside.json", content: "{}" },
        { path: "locales/en.json", content: '{"a":"Hello"}' },
      ],
    });
    expect(report.skippedFiles[0].path).toBe("../outside.json");
    expect(report.skippedFiles[0].reason).toContain("Unsafe file path");
  });

  it("produces a reproducible content hash and detects stale reports", () => {
    const files = [
      { path: "locales/en.json", content: '{"a":"Hello {{name}}","b":"Bye"}' },
      { path: "locales/bn.json", content: '{"a":"হ্যালো {{name}}","b":"বিদায়"}' },
    ];
    const hash1 = computeContentHash(files, "en");
    const hash2 = computeContentHash([...files].reverse(), "en");
    expect(hash1).toBe(hash2);

    const report = analyzer.analyze({ ...baseInput, files, config: { sourceLocale: "en", requiredLocales: ["bn"] } });
    expect(computeContentHash(files, "en")).toBe(report.contentHash);

    // Same content: gate passes.
    expect(evaluateQualityGate(report, files, "en").status).toBe("PASS");

    // Changed content after PASS: report becomes stale and cannot authorize completion.
    const changed = [
      { path: "locales/en.json", content: '{"a":"Hello {{name}}","b":"Changed"}' },
      files[1],
    ];
    const stale = evaluateQualityGate(report, changed, "en");
    expect(stale.status).toBe("STALE");
    expect(stale.allowed).toBe(false);
    expect(stale.stale).toBe(true);
  });

  it("blocks completion for missing, failed, and stale reports when localization is required", () => {
    const gate = new LocalizationGateService();
    const files = [
      { path: "locales/en.json", content: '{"a":"Hello {{name}}"}' },
      { path: "locales/bn.json", content: '{"a":"হ্যালো {{name}}"}' },
    ];
    expect(isLocalizationRequired(files.map((f) => f.path))).toBe(true);

    gate.requireLocalization("task_req");
    expect(gate.checkCompletion({ taskId: "task_req", files }).status).toBe("MISSING");

    const failing = analyzer.analyze({
      ...baseInput, taskId: "task_req",
      files: [
        { path: "locales/en.json", content: '{"a":"Hello {{name}}"}' },
        { path: "locales/bn.json", content: '{"a":"হ্যালো"}' },
      ],
      config: { sourceLocale: "en", requiredLocales: ["bn"] },
    });
    gate.recordReport(failing, files);
    expect(gate.checkCompletion({ taskId: "task_req", files }).allowed).toBe(false);

    const passing = analyzer.analyze({ ...baseInput, taskId: "task_ok", files, config: { sourceLocale: "en", requiredLocales: ["bn"] } });
    gate.recordReport(passing, files);
    expect(gate.checkCompletion({ taskId: "task_ok", files }).status).toBe("PASS");

    // Change content: stored report is now stale.
    const changed = [{ path: "locales/en.json", content: '{"a":"Changed {{name}}"}', }, files[1]];
    const staleResult = gate.checkCompletion({ taskId: "task_ok", files: changed });
    expect(staleResult.status).toBe("STALE");
    expect(staleResult.allowed).toBe(false);

    expect(gate.checkCompletion({ taskId: "task_unrelated" }).status).toBe("NOT_REQUIRED");
  });

  it("registers rule versions for every emitted deterministic rule", () => {
    for (const ruleId of ["LOC-ENC-001", "LOC-UNI-001", "LOC-STR-001", "LOC-STR-002", "LOC-STR-003", "LOC-STR-004", "LOC-PH-001", "LOC-PH-002", "LOC-MARKUP-001", "LOC-LANG-001", "LOC-LANG-002", "LOC-TERM-001", "LOC-PUNCT-001", "LOC-FMT-001"]) {
      expect(RULE_VERSIONS[ruleId]).toBeTruthy();
    }
  });
});

describe("optional semantic review layer", () => {
  it("never breaks deterministic analysis when the AI reviewer is unavailable", async () => {
    const files = [
      { path: "locales/en.json", content: '{"a":"Hello"}' },
      { path: "locales/bn.json", content: '{"a":"হ্যালো"}' },
    ];
    const report = analyzer.analyze({ ...baseInput, files, config: { sourceLocale: "en" } });
    const reviewer = { review: async () => { throw new Error("provider unavailable"); } };
    const result = await analyzer.applySemanticReview(report, [
      { sourceText: "Hello", translatedText: "হ্যালো", filePath: "locales/bn.json", key: "a" },
    ], reviewer);
    expect(result).toEqual(report);
  });

  it("demotes low-confidence semantic findings to suggestions and never blocks", async () => {
    const files = [
      { path: "locales/en.json", content: '{"a":"Hello"}' },
      { path: "locales/bn.json", content: '{"a":"হ্যালো"}' },
    ];
    const report = analyzer.analyze({ ...baseInput, files, config: { sourceLocale: "en" } });
    const reviewer = {
      review: async () => [
        {
          ruleId: "LOC-SEM-001", severity: "error" as const, confidence: 0.3,
          filePath: "locales/bn.json", locale: "bn",
          evidence: "low-confidence guess", explanation: "Uncertain semantic mismatch",
        },
        {
          ruleId: "LOC-SEM-001", severity: "warning" as const, confidence: 0.9,
          filePath: "locales/bn.json", locale: "bn",
          evidence: "clear mismatch", explanation: "Meaning differs from source",
          suggestedCorrection: "নমস্কার",
        },
      ],
    };
    const result = await analyzer.applySemanticReview(report, [
      { sourceText: "Hello", translatedText: "হ্যালো", filePath: "locales/bn.json", key: "a", sourceLocale: "en", targetLocale: "bn" },
    ], reviewer);
    expect(result.errors).toEqual([]);
    expect(result.qualityGateStatus).toBe("PASS");
    expect(result.suggestions.some((s) => s.evidence === "low-confidence guess")).toBe(true);
    expect(result.warnings.some((w) => w.evidence === "clear mismatch" && w.blocksCompletion === false)).toBe(true);
  });
});
