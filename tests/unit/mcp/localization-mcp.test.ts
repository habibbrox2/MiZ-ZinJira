/**
 * Integration tests for Zinjira authorization and Localization MCP tools.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { SqlPersistence } from "../../../src/core/persistence.js";
import { EventHandler } from "../../../src/core/event-handler.js";
import { TaskManager } from "../../../src/core/task-manager.js";
import { GitService } from "../../../src/core/git-service.js";
import { ApprovalManager } from "../../../src/security/approval-manager.js";
import { TaskOrchestrationStore } from "../../../src/core/task-orchestration-store.js";
import { OpencodeIntegration } from "../../../src/mcp/opencode-integration.js";

function makeIntegration() {
  const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "miz-localization-mcp-"));
  const orchestrationStore = new TaskOrchestrationStore({
    statePath: path.join(stateDirectory, "orchestration.json"),
  });
  const persistence = new SqlPersistence();
  const events = new EventHandler();
  const taskManager = new TaskManager({ persistence, events, orchestrationStore });
  const gitService = new GitService();
  const approvalManager = new ApprovalManager({
    persistence,
    policyVersion: "1.0",
    defaultTtlMs: 3600_000,
  });
  const integration = new OpencodeIntegration({ taskManager, gitService, approvalManager, orchestrationStore });
  return { persistence, integration, stateDirectory };
}

const goodFiles = [
  { path: "locales/en.json", content: '{"greeting":"Hello {{name}}"}' },
  { path: "locales/bn.json", content: '{"greeting":"হ্যালো {{name}}"}' },
];

const badFiles = [
  { path: "locales/en.json", content: '{"greeting":"Hello {{name}}","extra":"Extra"}' },
  { path: "locales/bn.json", content: '{"greeting":"হ্যালো"}' },
];

describe("localization MCP tools and Zinjira authorization", () => {
  let persistence: SqlPersistence;
  let integration: OpencodeIntegration;
  let stateDirectory: string;

  beforeEach(async () => {
    const m = makeIntegration();
    persistence = m.persistence;
    integration = m.integration;
    stateDirectory = m.stateDirectory;
    await persistence.init();
  });

  afterEach(() => {
    persistence.close();
    fs.rmSync(stateDirectory, { recursive: true, force: true });
  });

  it("exposes the localization MCP tools under both miz.* and legacy prefixes", () => {
    const names = integration.getTools().map((t) => t.name);
    for (const tool of [
      "miz.localization.analyze",
      "miz.localization.validate",
      "miz.localization.report",
      "miz.localization.quality_gate",
      "miz.localization.exceptions",
    ]) {
      expect(names).toContain(tool);
    }
    expect(names).toContain("made-in-zinjira.localization.analyze");
    expect(names).toContain("specweft.localization.analyze");
  });

  it("allows Zinjira and the legacy opencode alias, and rejects Codex and Claude at the MCP boundary", async () => {
    const allowed = await integration.callTool("miz.localization.analyze", {
      projectId: "proj_1", taskId: "task_1", files: goodFiles, agentId: "zinjira",
    });
    expect(allowed.ok).toBe(true);

    const legacyAllowed = await integration.callTool("miz.localization.analyze", {
      projectId: "proj_1", taskId: "task_legacy", files: goodFiles, agentId: "opencode",
    });
    expect(legacyAllowed.ok).toBe(true);

    for (const agentId of ["codex", "claude", "zinjira-admin", ""]) {
      const denied = await integration.callTool("miz.localization.analyze", {
        projectId: "proj_1", taskId: "task_denied", files: goodFiles, agentId,
      });
      expect(denied.ok).toBe(false);
      expect(denied.error).toContain("Agent authorization denied");
    }

    // Non-localization MCP tools are also protected.
    const deniedCreate = await integration.callTool("miz.create_task", {
      projectId: "proj_x", title: "T", description: "D", agentId: "codex",
    });
    expect(deniedCreate.ok).toBe(false);
    expect(deniedCreate.error).toContain("Agent authorization denied");
  });

  it("analyzes localization files, stores the report, and returns a gate decision", async () => {
    const analyzed = await integration.callTool("miz.localization.analyze", {
      projectId: "proj_1", taskId: "task_pass", files: goodFiles, requiredLocales: ["bn"],
    });
    expect(analyzed.ok).toBe(true);
    const report = analyzed.data as { qualityGateStatus: string; contentHash: string };
    expect(report.qualityGateStatus).toBe("PASS");
    expect(report.contentHash).toMatch(/^[a-f0-9]{64}$/);

    const stored = await integration.callTool("miz.localization.report", { taskId: "task_pass" });
    expect(stored.ok).toBe(true);
    expect((stored.data as { contentHash: string }).contentHash).toBe(report.contentHash);

    const gate = await integration.callTool("miz.localization.quality_gate", { taskId: "task_pass" });
    expect(gate.ok).toBe(true);
    expect((gate.data as { allowed: boolean }).allowed).toBe(true);

    // Changing content makes the stored report stale; completion is no longer allowed.
    const changed = [
      { path: "locales/en.json", content: '{"greeting":"Changed {{name}}"}' },
      goodFiles[1],
    ];
    const staleGate = await integration.callTool("miz.localization.quality_gate", {
      taskId: "task_pass", files: changed,
    });
    expect((staleGate.data as { status: string; allowed: boolean }).status).toBe("STALE");
    expect((staleGate.data as { allowed: boolean }).allowed).toBe(false);
  });

  it("blocks COMPLETED transition when a required localization report fails", async () => {
    const created = await integration.callTool("miz.create_task", {
      projectId: "proj_gate", title: "Localize UI", description: "Add Bengali strings",
    });
    const taskId = (created.data as { taskId: string }).taskId;

    const analyzed = await integration.callTool("miz.localization.analyze", {
      projectId: "proj_gate", taskId, files: badFiles, requiredLocales: ["bn"],
    });
    expect(analyzed.ok).toBe(true);
    expect((analyzed.data as { qualityGateStatus: string }).qualityGateStatus).toBe("FAIL");

    const completed = await integration.callTool("miz.transition_task", {
      taskId, nextStatus: "COMPLETED",
    });
    expect(completed.ok).toBe(false);
    expect(completed.error).toContain("Localization quality gate blocked completion");
  });

  it("rejects traversal and absolute paths in localization file inputs", async () => {
    for (const badPath of ["../secret.json", "/etc/passwd", "C:/secret.json", "locales/./en.json"]) {
      const result = await integration.callTool("miz.localization.analyze", {
        projectId: "proj_1", taskId: "task_bad", files: [{ path: badPath, content: "{}" }],
      });
      expect(result.ok).toBe(false);
      expect(result.error).toContain("Unsafe file path");
    }
  });

  it("ignores unapproved exceptions and honors approved ones", async () => {
    const result = await integration.callTool("miz.localization.exceptions", {
      exceptions: [
        { ruleId: "LOC-PH-002", justification: "approved", approved: true, approvedBy: "user_1" },
        { ruleId: "LOC-PH-002", justification: "not approved", approved: false },
        { ruleId: "LOC-STR-003", justification: "no approver", approved: true },
      ],
    });
    expect(result.ok).toBe(true);
    const data = result.data as { approved: unknown[]; ignoredCount: number };
    expect(data.approved).toHaveLength(1);
    expect(data.ignoredCount).toBe(2);

    const withException = await integration.callTool("miz.localization.analyze", {
      projectId: "proj_1", taskId: "task_exc",
      files: [
        { path: "locales/en.json", content: '{"greeting":"Hello {{name}}"}' },
        { path: "locales/bn.json", content: '{"greeting":"হ্যালো"}' },
      ],
      requiredLocales: ["bn"],
      exceptions: [{
        ruleId: "LOC-PH-002", key: "greeting", justification: "Reviewed and approved",
        approved: true, approvedBy: "user_1",
      }],
    });
    expect(withException.ok).toBe(true);
    expect((withException.data as { qualityGateStatus: string }).qualityGateStatus).toBe("PASS");
  });

  it("validates that the validate tool returns a compact gate decision", async () => {
    const result = await integration.callTool("miz.localization.validate", {
      projectId: "proj_1", taskId: "task_validate", files: badFiles,
    });
    expect(result.ok).toBe(true);
    const data = result.data as { valid: boolean; qualityGateStatus: string };
    expect(data.valid).toBe(false);
    expect(data.qualityGateStatus).toBe("FAIL");
  });
});
