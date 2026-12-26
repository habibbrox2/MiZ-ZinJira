/**
 * Content hashing for localization reports.
 *
 * Reports are bound to the exact source content that was evaluated so a stale
 * PASS cannot authorize completion after files change.
 */

import crypto from "node:crypto";
import type { SourceFileInput } from "./types.js";

/** Compute a stable SHA-256 hash over the evaluated source files. */
export function computeContentHash(
  files: ReadonlyArray<SourceFileInput>,
  sourceLocale: string,
): string {
  const canonical = [...files]
    .map((f) => ({
      path: f.path.replace(/\\/g, "/"),
      locale: f.locale ?? null,
      content: f.content,
    }))
    .sort((a, b) => a.path.localeCompare(b.path) || (a.locale ?? "").localeCompare(b.locale ?? ""));
  const payload = JSON.stringify({ sourceLocale, files: canonical });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}
