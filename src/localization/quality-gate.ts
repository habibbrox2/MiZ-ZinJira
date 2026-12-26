/**
 * MIZ Localization Quality Gate.
 *
 * Blocks task completion when a required localization report is missing, stale,
 * invalid, or contains blocking failures. Approved exceptions (sanitized in the
 * analyzer) are the only way to relax a blocking issue, and they remain visible
 * in the report.
 */

import { computeContentHash } from "./hash.js";
import type {
  LocalizationReport,
  QualityGateResult,
  SourceFileInput,
} from "./types.js";
import type { TaskCompletionGuard } from "../core/task-manager.js";

const LOCALE_PATH_PATTERN = /(?:^|\/)(?:locales?|i18n|l10n|lang|translations?|messages)(?:\/|\.|$)/i;
const LOCALIZATION_EXTENSIONS = new Set([".json", ".yaml", ".yml", ".po", ".xliff", ".xlf", ".arb", ".properties"]);

export function isLocalizationRelevantPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  if (LOCALE_PATH_PATTERN.test(normalized)) return true;
  const ext = normalized.slice(normalized.lastIndexOf("."));
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  // Locale-suffixed resources such as messages.bn.json.
  if (LOCALIZATION_EXTENSIONS.has(ext) && /\.[a-z]{2,3}(?:-[a-z]{2})?\./.test(base)) return true;
  return false;
}

export function isLocalizationRequired(files: ReadonlyArray<string>): boolean {
  return files.some((f) => isLocalizationRelevantPath(f));
}

/** Evaluate a report without a freshness check. */
export function evaluateReportGate(report: LocalizationReport): QualityGateResult {
  const blocking = report.errors.filter((i) => i.blocksCompletion);
  const reasons: string[] = [];
  let status: QualityGateResult["status"] = "PASS";

  if (report.qualityGateStatus === "INVALID") {
    status = "INVALID";
    reasons.push("Localization report is invalid or was not produced by a completed analysis");
  } else if (blocking.length > 0) {
    status = "FAIL";
    reasons.push(`${blocking.length} blocking localization issue(s) remain`);
  } else if (report.qualityGateStatus === "FAIL") {
    status = "FAIL";
    reasons.push("Localization report marked the quality gate as failed");
  }

  return {
    status,
    allowed: status === "PASS",
    reasons,
    blockingIssues: blocking,
    stale: false,
  };
}

/** Evaluate a report and verify it matches the current source content. */
export function evaluateQualityGate(
  report: LocalizationReport,
  currentFiles?: ReadonlyArray<SourceFileInput>,
  sourceLocale = "en",
): QualityGateResult {
  if (currentFiles) {
    const currentHash = computeContentHash(currentFiles, sourceLocale);
    if (currentHash !== report.contentHash) {
      const base = evaluateReportGate(report);
      return {
        status: "STALE",
        allowed: false,
        reasons: [
          "Localization report is stale: source content changed after the report was produced",
          ...base.reasons,
        ],
        blockingIssues: base.blockingIssues,
        stale: true,
      };
    }
  }
  return evaluateReportGate(report);
}

export interface CompletionGuardInput {
  readonly taskId: string;
  readonly files?: ReadonlyArray<SourceFileInput>;
  /**
   * Files changed by the task (for example from the latest queue checkpoint).
   * Locale-style paths here require a localization report even when no analysis
   * has been run yet.
   */
  readonly changedFiles?: ReadonlyArray<string>;
  /** Force requirement even when no locale-style paths are present. */
  readonly requireLocalization?: boolean;
  readonly sourceLocale?: string;
}

export interface CompletionGuardResult {
  readonly allowed: boolean;
  readonly reason: string;
  readonly status: "PASS" | "FAIL" | "INVALID" | "STALE" | "MISSING" | "NOT_REQUIRED";
}

/**
 * Tracks the latest localization report per task and answers completion checks.
 * A report recorded for a task is invalidated automatically when files change.
 */
export class LocalizationGateService {
  private reports = new Map<string, LocalizationReport>();
  private requiredTasks = new Set<string>();
  private lastFiles = new Map<string, ReadonlyArray<SourceFileInput>>();

  recordReport(report: LocalizationReport, files?: ReadonlyArray<SourceFileInput>): void {
    this.reports.set(report.taskId, report);
    if (files) this.lastFiles.set(report.taskId, files);
  }

  getReport(taskId: string): LocalizationReport | undefined {
    return this.reports.get(taskId);
  }

  requireLocalization(taskId: string): void {
    this.requiredTasks.add(taskId);
  }

  checkCompletion(input: CompletionGuardInput): CompletionGuardResult {
    const report = this.reports.get(input.taskId);
    const files = input.files ?? this.lastFiles.get(input.taskId);
    const required =
      input.requireLocalization === true ||
      this.requiredTasks.has(input.taskId) ||
      (files ? isLocalizationRequired(files.map((f) => f.path)) : false) ||
      (input.changedFiles ? isLocalizationRequired(input.changedFiles) : false);

    if (!required) {
      return { allowed: true, reason: "Localization validation is not required for this task", status: "NOT_REQUIRED" };
    }
    if (!report) {
      return {
        allowed: false,
        reason: "Localization report is missing for a task that requires localization validation",
        status: "MISSING",
      };
    }
    const gate = evaluateQualityGate(report, files, input.sourceLocale ?? "en");
    if (gate.status === "STALE") {
      return { allowed: false, reason: "Localization report is stale; re-run localization analysis", status: "STALE" };
    }
    if (!gate.allowed) {
      return {
        allowed: false,
        reason: gate.reasons.join("; ") || `Localization quality gate failed (${gate.status})`,
        status: gate.status === "INVALID" ? "INVALID" : "FAIL",
      };
    }
    return { allowed: true, reason: "Localization quality gate passed", status: "PASS" };
  }
}

/**
 * Build a TaskManager completion guard that uses the shared localization gate
 * and the latest persisted queue checkpoint for changed files. Direct calls to
 * TaskManager.transitionTask therefore obey the same completion gate as MCP.
 */
export function createLocalizationCompletionGuard(
  gate: LocalizationGateService,
  store: {
    getCheckpoint(taskId: string): Promise<{ changedFiles: readonly string[] } | undefined> | { changedFiles: readonly string[] } | undefined;
  },
): TaskCompletionGuard {
  return async ({ taskId }) => {
    const checkpoint = await store.getCheckpoint(taskId);
    const result = gate.checkCompletion({
      taskId,
      changedFiles: checkpoint?.changedFiles ?? [],
    });
    if (result.allowed) return { allowed: true };
    return {
      allowed: false,
      reason: `Localization quality gate blocked completion (${result.status}): ${result.reason}`,
    };
  };
}
