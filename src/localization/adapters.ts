/**
 * MIZ Localization Quality Engine — extraction adapters.
 *
 * Adapters extract user-facing strings from supported file formats. Extraction
 * coverage is reported separately from validation coverage. Adapters never
 * execute code or interpret source content; they parse text only.
 */

import path from "node:path";
import type {
  DuplicateKeyIssue,
  ExtractedString,
  ExtractionResult,
  ExtractorAdapter,
  MalformedResourceIssue,
  SourceFileInput,
} from "./types.js";

function lineAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content[i] === "\n") line++;
  }
  return line;
}

function emptyResult(): ExtractionResult {
  return { strings: [], skipped: [], duplicateKeys: [], malformed: [] };
}

function extensionOf(filePath: string): string {
  return path.posix.extname(filePath.replace(/\\/g, "/")).toLowerCase();
}

/** Reject absolute paths and traversal segments in input file paths. */
export function isSafeRelativePath(filePath: string): boolean {
  if (typeof filePath !== "string" || filePath.trim().length === 0) return false;
  if (filePath.includes("\0")) return false;
  const normalized = filePath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized)) return false;
  const parts = normalized.split("/");
  return !parts.includes("..") && !parts.includes(".");
}

// ---------------------------------------------------------------------------
// JSON adapter with duplicate-key and structure detection
// ---------------------------------------------------------------------------

interface JsonNode {
  value: unknown;
  keys: DuplicateKeyIssue[];
  malformed: MalformedResourceIssue[];
}

/**
 * Small recursive JSON parser that preserves duplicate-key detection, which
 * JSON.parse silently loses. Throws on malformed structure via captured state.
 */
function parseJsonWithDuplicates(content: string, filePath: string): JsonNode {
  let i = 0;
  const keys: DuplicateKeyIssue[] = [];
  const malformed: MalformedResourceIssue[] = [];

  const skipWs = () => {
    while (i < content.length && /[\s\uFEFF]/.test(content[i])) i++;
  };

  const parseString = (): string => {
    const start = i;
    if (content[i] !== '"') throw new Error("Expected string");
    i++;
    let out = "";
    while (i < content.length) {
      const ch = content[i];
      if (ch === "\\") {
        const next = content[i + 1];
        if (next === undefined) throw new Error("Unterminated escape");
        if (next === "u") {
          const hex = content.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error("Invalid unicode escape");
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else {
          const escapes: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
          out += escapes[next] ?? next;
          i += 2;
        }
        continue;
      }
      if (ch === '"') {
        i++;
        return out;
      }
      out += ch;
      i++;
    }
    void start;
    throw new Error("Unterminated string");
  };

  const parseValue = (): unknown => {
    skipWs();
    const ch = content[i];
    if (ch === "{") {
      i++;
      const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      const seen = new Set<string>();
      skipWs();
      if (content[i] === "}") { i++; return obj; }
      while (i < content.length) {
        skipWs();
        const keyStart = i;
        const key = parseString();
        if (seen.has(key)) keys.push({ filePath, key, line: lineAt(content, keyStart) });
        seen.add(key);
        skipWs();
        if (content[i] !== ":") throw new Error("Expected ':'");
        i++;
        obj[key] = parseValue();
        skipWs();
        if (content[i] === ",") { i++; continue; }
        if (content[i] === "}") { i++; return obj; }
        throw new Error("Expected ',' or '}'");
      }
      throw new Error("Unterminated object");
    }
    if (ch === "[") {
      i++;
      const arr: unknown[] = [];
      skipWs();
      if (content[i] === "]") { i++; return arr; }
      while (i < content.length) {
        arr.push(parseValue());
        skipWs();
        if (content[i] === ",") { i++; continue; }
        if (content[i] === "]") { i++; return arr; }
        throw new Error("Expected ',' or ']'");
      }
      throw new Error("Unterminated array");
    }
    if (ch === '"') return parseString();
    if (content.startsWith("true", i)) { i += 4; return true; }
    if (content.startsWith("false", i)) { i += 5; return false; }
    if (content.startsWith("null", i)) { i += 4; return null; }
    const numMatch = content.slice(i).match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (numMatch) { i += numMatch[0].length; return Number(numMatch[0]); }
    throw new Error("Unexpected token");
  };

  try {
    skipWs();
    const value = parseValue();
    skipWs();
    if (i < content.length) throw new Error("Trailing content after JSON value");
    return { value, keys, malformed };
  } catch (err) {
    malformed.push({
      filePath,
      reason: `Malformed JSON resource: ${err instanceof Error ? err.message : "parse error"}`,
      line: lineAt(content, i),
    });
    return { value: null, keys, malformed };
  }
}

function flattenResource(
  value: unknown,
  basePath: string,
  locale: string | undefined,
  filePath: string,
  strings: ExtractedString[],
  lineResolver: (key: string) => number | undefined,
): void {
  if (typeof value === "string") {
    strings.push({
      key: basePath,
      text: value,
      filePath,
      locale,
      line: lineResolver(basePath),
      isResourceEntry: true,
    });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => flattenResource(entry, basePath ? `${basePath}[${index}]` : `[${index}]`, locale, filePath, strings, lineResolver));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      flattenResource(entry, basePath ? `${basePath}.${key}` : key, locale, filePath, strings, lineResolver);
    }
  }
}

function localeFromPath(filePath: string): string | undefined {
  const normalized = filePath.replace(/\\/g, "/");
  // e.g. locales/bn.json, i18n/en-US/messages.json, messages.ar.json
  const dirMatch = normalized.match(/(?:locales?|i18n|lang|translations?)\/([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,4})?)(?:\/|[^/]*$)/i);
  if (dirMatch) return dirMatch[1].replace("_", "-");
  const suffixMatch = normalized.match(/[._]([a-z]{2,3}(?:-[A-Za-z]{2})?)\.(json|ya?ml)$/i);
  return suffixMatch ? suffixMatch[1] : undefined;
}

/** Adapter for JSON translation resources. */
export class JsonAdapter implements ExtractorAdapter {
  readonly id = "json";
  readonly extensions = [".json"] as const;

  extract(file: SourceFileInput): ExtractionResult {
    const result = emptyResult();
    // Plain JSON translation resources are analyzed as key/value entries.
    const parsed = parseJsonWithDuplicates(file.content, file.path);
    result.malformed.push(...parsed.malformed);
    result.duplicateKeys.push(...parsed.keys);
    if (parsed.malformed.length > 0 || parsed.value === null) return result;

    const locale = file.locale ?? localeFromPath(file.path);
    const strings: ExtractedString[] = [];
    // Track line positions by key for diagnostics.
    const lineByKey = new Map<string, number>();
    const keyRegex = /"([^"\\{]+)"\s*:/g;
    let match: RegExpExecArray | null;
    while ((match = keyRegex.exec(file.content)) !== null) {
      const key = match[1];
      if (!lineByKey.has(key)) lineByKey.set(key, lineAt(file.content, match.index));
    }
    flattenResource(parsed.value, "", locale, file.path, strings, (key) => lineByKey.get(key.split(".").pop() ?? key));
    result.strings.push(...strings);
    return result;
  }
}

// ---------------------------------------------------------------------------
// JavaScript / TypeScript adapter
// ---------------------------------------------------------------------------

function extractStringLiterals(content: string): Array<{ text: string; index: number }> {
  const found: Array<{ text: string; index: number }> = [];
  const regex = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    found.push({ text: match[2], index: match.index });
  }
  return found;
}

/** Adapter for JavaScript/TypeScript source files. */
export class JavaScriptAdapter implements ExtractorAdapter {
  readonly id = "javascript";
  readonly extensions = [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"] as const;

  extract(file: SourceFileInput): ExtractionResult {
    const result = emptyResult();
    const strings: ExtractedString[] = [];
    // Focus on recognizable i18n calls: t("key", "text"), translate("..."), __("..."), _("..."), $t("...").
    const callRegex = /\b(?:t|translate|__|_|\$t|i18n\.t|getText)\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\\n])*)\1(?:\s*,\s*(["'`])((?:\\.|(?!\3)[^\\\n])*)\3)?/g;
    let match: RegExpExecArray | null;
    while ((match = callRegex.exec(file.content)) !== null) {
      const key = match[2];
      const text = match[4] ?? match[2];
      strings.push({
        key,
        text,
        filePath: file.path,
        locale: file.locale,
        line: lineAt(file.content, match.index),
        isResourceEntry: false,
      });
    }
    // Also extract object-literal values that look like user-facing messages.
    const objRegex = /\b(?:label|title|message|placeholder|description|text|error)\s*:\s*(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
    while ((match = objRegex.exec(file.content)) !== null) {
      strings.push({
        text: match[2],
        filePath: file.path,
        locale: file.locale,
        line: lineAt(file.content, match.index),
        isResourceEntry: false,
      });
    }
    result.strings.push(...strings);
    return result;
  }
}

// ---------------------------------------------------------------------------
// HTML adapter
// ---------------------------------------------------------------------------

/** Adapter for HTML files: text nodes and user-facing attributes. */
export class HtmlAdapter implements ExtractorAdapter {
  readonly id = "html";
  readonly extensions = [".html", ".htm"] as const;

  extract(file: SourceFileInput): ExtractionResult {
    const result = emptyResult();
    const strings: ExtractedString[] = [];
    let body = file.content.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
    body = body.replace(/<script\b[\s\S]*?<\/script>/gi, (m) => m.replace(/[^\n]/g, " "));
    body = body.replace(/<style\b[\s\S]*?<\/style>/gi, (m) => m.replace(/[^\n]/g, " "));

    // Text nodes.
    const textRegex = />([^<]+)</g;
    let match: RegExpExecArray | null;
    while ((match = textRegex.exec(body)) !== null) {
      const raw = match[1];
      const text = raw.trim();
      if (text.length === 0) continue;
      const leading = raw.indexOf(text);
      strings.push({
        text,
        filePath: file.path,
        locale: file.locale,
        line: lineAt(body, match.index + 1 + leading),
        isResourceEntry: false,
      });
    }
    // User-facing attributes.
    const attrRegex = /\b(?:title|alt|placeholder|aria-label|aria-description|value)\s*=\s*(["'])((?:\\.|(?!\1)[^\\])*)\1/gi;
    while ((match = attrRegex.exec(body)) !== null) {
      const text = match[2].trim();
      if (text.length === 0) continue;
      strings.push({
        text,
        filePath: file.path,
        locale: file.locale,
        line: lineAt(body, match.index),
        isResourceEntry: false,
      });
    }
    result.strings.push(...strings);
    return result;
  }
}

// ---------------------------------------------------------------------------
// CSS adapter
// ---------------------------------------------------------------------------

/** Adapter for CSS files: `content: "..."` values. */
export class CssAdapter implements ExtractorAdapter {
  readonly id = "css";
  readonly extensions = [".css", ".scss", ".less"] as const;

  extract(file: SourceFileInput): ExtractionResult {
    const result = emptyResult();
    const strings: ExtractedString[] = [];
    const regex = /\bcontent\s*:\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(file.content)) !== null) {
      strings.push({
        text: match[2],
        filePath: file.path,
        locale: file.locale,
        line: lineAt(file.content, match.index),
        isResourceEntry: false,
      });
    }
    result.strings.push(...strings);
    return result;
  }
}

// ---------------------------------------------------------------------------
// PHP adapter
// ---------------------------------------------------------------------------

/** Adapter for PHP files: translation calls and associative-array values. */
export class PhpAdapter implements ExtractorAdapter {
  readonly id = "php";
  readonly extensions = [".php"] as const;

  extract(file: SourceFileInput): ExtractionResult {
    const result = emptyResult();
    const strings: ExtractedString[] = [];
    const callRegex = /\b(?:__|_e|esc_html__|esc_html_e|_x|translate)\s*\(\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g;
    let match: RegExpExecArray | null;
    while ((match = callRegex.exec(file.content)) !== null) {
      strings.push({
        text: match[2],
        filePath: file.path,
        locale: file.locale,
        line: lineAt(file.content, match.index),
        isResourceEntry: false,
      });
    }
    const arrayRegex = /=>\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g;
    while ((match = arrayRegex.exec(file.content)) !== null) {
      strings.push({
        text: match[2],
        filePath: file.path,
        locale: file.locale,
        line: lineAt(file.content, match.index),
        isResourceEntry: false,
      });
    }
    result.strings.push(...strings);
    return result;
  }
}

// ---------------------------------------------------------------------------
// YAML adapter
// ---------------------------------------------------------------------------

/** Adapter for simple YAML translation resources. */
export class YamlAdapter implements ExtractorAdapter {
  readonly id = "yaml";
  readonly extensions = [".yaml", ".yml"] as const;

  extract(file: SourceFileInput): ExtractionResult {
    const result = emptyResult();
    const strings: ExtractedString[] = [];
    const locale = file.locale ?? localeFromPath(file.path);
    const lines = file.content.split(/\r?\n/);
    const keyStack: string[] = [];
    for (let idx = 0; idx < lines.length; idx++) {
      const raw = lines[idx];
      if (!raw.trim() || raw.trim().startsWith("#")) continue;
      const match = raw.match(/^(\s*)([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
      if (!match) continue;
      const indent = match[1].length;
      const key = match[2];
      const valueRaw = match[3].trim();
      const depth = Math.floor(indent / 2);
      keyStack.length = Math.min(keyStack.length, depth);
      keyStack[depth] = key;
      if (valueRaw.length === 0) continue;
      let value = valueRaw;
      const isQuoted = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
      if (isQuoted) value = value.slice(1, -1);
      else value = value.replace(/\s+#.*$/, "");
      if (/^[|>][+-]?$/.test(value)) continue;
      strings.push({
        key: keyStack.slice(0, depth + 1).join("."),
        text: value,
        filePath: file.path,
        locale,
        line: idx + 1,
        isResourceEntry: true,
      });
    }
    result.strings.push(...strings);
    return result;
  }
}

// ---------------------------------------------------------------------------
// Markdown adapter
// ---------------------------------------------------------------------------

/** Adapter for Markdown files: prose lines, skipping fenced code blocks. */
export class MarkdownAdapter implements ExtractorAdapter {
  readonly id = "markdown";
  readonly extensions = [".md", ".mdx"] as const;

  extract(file: SourceFileInput): ExtractionResult {
    const result = emptyResult();
    const strings: ExtractedString[] = [];
    const lines = file.content.split(/\r?\n/);
    let inFence = false;
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const cleaned = line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^\s*[-*+]\s+/, "")
        .replace(/^\s*\d+\.\s+/, "")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[`*_~]/g, "")
        .trim();
      if (cleaned.length === 0) continue;
      strings.push({
        text: cleaned,
        filePath: file.path,
        locale: file.locale,
        line: idx + 1,
        isResourceEntry: false,
      });
    }
    result.strings.push(...strings);
    return result;
  }
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export const DEFAULT_ADAPTERS: ReadonlyArray<ExtractorAdapter> = Object.freeze([
  new JsonAdapter(),
  new JavaScriptAdapter(),
  new HtmlAdapter(),
  new CssAdapter(),
  new PhpAdapter(),
  new YamlAdapter(),
  new MarkdownAdapter(),
]);

export class ExtractorRegistry {
  private adapters: ExtractorAdapter[] = [];

  constructor(adapters: ReadonlyArray<ExtractorAdapter> = DEFAULT_ADAPTERS) {
    this.adapters = [...adapters];
  }

  register(adapter: ExtractorAdapter): void {
    if (!adapter || typeof adapter.id !== "string") throw new Error("Invalid extractor adapter");
    if (this.adapters.some((a) => a.id === adapter.id)) throw new Error(`Adapter already registered: ${adapter.id}`);
    this.adapters.push(adapter);
  }

  listAdapters(): ReadonlyArray<{ id: string; extensions: ReadonlyArray<string> }> {
    return this.adapters.map((a) => ({ id: a.id, extensions: a.extensions }));
  }

  extract(file: SourceFileInput): ExtractionResult {
    const ext = extensionOf(file.path);
    const adapter = this.adapters.find((a) => a.extensions.includes(ext));
    if (!adapter) {
      return {
        strings: [],
        skipped: [{ path: file.path, reason: `No extraction adapter for "${ext || "(no extension)"}"` }],
        duplicateKeys: [],
        malformed: [],
      };
    }
    const result = adapter.extract(file);
    if (!result) {
      return {
        strings: [],
        skipped: [{ path: file.path, reason: `Adapter ${adapter.id} declined file` }],
        duplicateKeys: [],
        malformed: [],
      };
    }
    return result;
  }
}

/** Extract all literal strings from a file (helper for tests/tools). */
export function extractStringLiteralsForTest(content: string): string[] {
  return extractStringLiterals(content).map((s) => s.text);
}
