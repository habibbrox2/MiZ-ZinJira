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
import { LocalizationGateService, createLocalizationCompletionGuard } from "../../../src/localization/quality-gate.js";

function makeIntegration(options: { trustedHostAgentId?: string; allowLegacyOpencodeAlias?: boolean } = {}) {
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
  const integration = new OpencodeIntegration({
    taskManager,
    gitService,
    approvalManager,
    orchestrationStore,
    ...options,
  });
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
    // Match the MCP server wiring, which supplies a trusted host identity.
    const m = makeIntegration({ trustedHostAgentId: "zinjira" });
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

  it("lets Zinjira invoke the DeepSeek Harness bridge while denying the DeepSeek identity direct MIZ access", async () => {
    const previousDshCliPath = process.env.DSH_CLI_PATH;
    const previousHarnessCli = process.env.DEEPSEEK_HARNESS_CLI;
    const previousPath = process.env.PATH;
    process.env.DSH_CLI_PATH = path.join(os.tmpdir(), "miz-no-dsh-cli");
    process.env.DEEPSEEK_HARNESS_CLI = "";
    process.env.PATH = "";
    try {
      const denied = await integration.callTool("miz.localization.analyze", {
        projectId: "proj_1", taskId: "task_dsh", files: goodFiles, agentId: "deepseek-harness",
      });
      expect(denied.ok).toBe(false);

      const delegated = await integration.callTool("miz.dsh.execute", {
        taskId: "task_dsh",
        projectId: "proj_1",
        userRequest: "status",
        allowedOperations: ["status"],
        agentId: "zinjira",
      });
      expect(delegated.ok).toBe(true);
      expect((delegated.data as { success?: boolean }).success).toBe(true);
      expect((delegated.data as { metadata?: { backend?: string } }).metadata?.backend).toBe("native");

      const deniedBridge = await integration.callTool("miz.dsh.status", {
        projectId: "proj_1",
        agentId: "deepseek-harness",
      });
      expect(deniedBridge.ok).toBe(false);
    } finally {
      if (previousDshCliPath === undefined) delete process.env.DSH_CLI_PATH;
      else process.env.DSH_CLI_PATH = previousDshCliPath;
      if (previousHarnessCli === undefined) delete process.env.DEEPSEEK_HARNESS_CLI;
      else process.env.DEEPSEEK_HARNESS_CLI = previousHarnessCli;
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  it("allows Zinjira and rejects Codex, Claude, DeepSeek Harness, and the legacy opencode alias by default", async () => {
    const allowed = await integration.callTool("miz.localization.analyze", {
      projectId: "proj_1", taskId: "task_1", files: goodFiles, agentId: "zinjira",
    });
    expect(allowed.ok).toBe(true);

    const legacyDenied = await integration.callTool("miz.localization.analyze", {
      projectId: "proj_1", taskId: "task_legacy", files: goodFiles, agentId: "opencode",
    });
    expect(legacyDenied.ok).toBe(false);
    expect(legacyDenied.error).toContain("AGENT_LEGACY_ALIAS_DISABLED");

    for (const agentId of ["codex", "claude", "deepseek-harness", "zinjira-admin", ""]) {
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

  it("allows the legacy opencode alias only with explicit configuration", async () => {
    const legacy = makeIntegration({ trustedHostAgentId: "zinjira", allowLegacyOpencodeAlias: true });
    await legacy.persistence.init();
    try {
      const legacyAllowed = await legacy.integration.callTool("miz.localization.analyze", {
        projectId: "proj_1", taskId: "task_legacy", files: goodFiles, agentId: "opencode",
      });
      expect(legacyAllowed.ok).toBe(true);
    } finally {
      legacy.persistence.close();
      fs.rmSync(legacy.stateDirectory, { recursive: true, force: true });
    }
  });

  it("fails closed when agentId is missing and no trusted host identity is configured", async () => {
    const untrusted = makeIntegration();
    await untrusted.persistence.init();
    try {
      const missing = await untrusted.integration.callTool("miz.localization.analyze", {
        projectId: "proj_1", taskId: "task_missing", files: goodFiles,
      });
      expect(missing.ok).toBe(false);
      expect(missing.error).toContain("AGENT_IDENTITY_MISSING");

      const createMissing = await untrusted.integration.callTool("miz.create_task", {
        projectId: "proj_1", title: "T", description: "D",
      });
      expect(createMissing.ok).toBe(false);
      expect(createMissing.error).toContain("AGENT_IDENTITY_MISSING");
    } finally {
      untrusted.persistence.close();
      fs.rmSync(untrusted.stateDirectory, { recursive: true, force: true });
    }
  });

  it("uses the explicitly wired trusted host identity when agentId is missing", async () => {
    // The beforeEach integration has trustedHostAgentId: "zinjira".
    const result = await integration.callTool("miz.localization.analyze", {
      projectId: "proj_1", taskId: "task_trusted", files: goodFiles,
    });
    expect(result.ok).toBe(true);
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

  it("blocks COMPLETED and completed queue releases when changed files are locale-style and no report exists", async () => {
    const created = await integration.callTool("miz.create_task", {
      projectId: "proj_missing_report", title: "Localize menu", description: "Edit locale files",
    });
    const taskId = (created.data as { taskId: string }).taskId;
    const claimed = await integration.callTool("miz.queue.claim_next", {
      projectId: "proj_missing_report", ownerSessionId: "session_missing",
    });
    const { lock } = claimed.data as { lock: { token: string } };

    const checkpointed = await integration.callTool("miz.queue.checkpoint", {
      taskId,
      projectId: "proj_missing_report",
      ownerSessionId: "session_missing",
      lockToken: lock.token,
      userRequest: "Translate the menu",
      completedSteps: ["updated locales/en.json"],
      remainingSteps: [],
      nextAction: "complete",
      changedFiles: ["locales/en.json"],
      git: {},
      tests: [],
      knownBlockers: [],
      agent: {},
    });
    expect(checkpointed.ok).toBe(true);

    const completed = await integration.callTool("miz.transition_task", {
      taskId,
      nextStatus: "COMPLETED",
      ownerSessionId: "session_missing",
      lockToken: lock.token,
    });
    expect(completed.ok).toBe(false);
    expect(completed.error).toContain("Localization quality gate blocked completion (MISSING)");

    const released = await integration.callTool("miz.queue.release", {
      projectId: "proj_missing_report",
      taskId,
      ownerSessionId: "session_missing",
      lockToken: lock.token,
      outcome: "completed",
    });
    expect(released.ok).toBe(false);
    expect(released.error).toContain("Localization quality gate blocked completion (MISSING)");
  });

  it("also blocks completion when locale-style changed files are supplied directly without a checkpoint", async () => {
    const created = await integration.callTool("miz.create_task", {
      projectId: "proj_missing_direct", title: "Localize dialog", description: "Edit i18n files",
    });
    const taskId = (created.data as { taskId: string }).taskId;

    const completed = await integration.callTool("miz.transition_task", {
      taskId, nextStatus: "COMPLETED", changedFiles: ["i18n/messages.bn.json"],
    });
    expect(completed.ok).toBe(false);
    expect(completed.error).toContain("Localization quality gate blocked completion (MISSING)");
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

  it("blocks direct TaskManager completion through the injected localization guard", async () => {
    const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "miz-localization-direct-"));
    const store = new TaskOrchestrationStore({ statePath: path.join(stateDirectory, "orchestration.json") });
    const directPersistence = new SqlPersistence();
    await directPersistence.init();
    try {
      const gate = new LocalizationGateService();
      const directTasks = new TaskManager({
        persistence: directPersistence,
        events: new EventHandler(),
        orchestrationStore: store,
        completionGuard: createLocalizationCompletionGuard(gate, store),
      });
      const task = await directTasks.createTask({
        projectId: "proj_direct_guard", title: "Direct guard", description: "Direct completion must be guarded",
      });
      const claim = await store.claimNext({
        projectId: task.projectId, ownerSessionId: "session-direct", ownerPid: process.pid,
      });
      expect(claim?.entry.taskId).toBe(task.id);
      const execution = { ownerSessionId: "session-direct", lockToken: claim!.lock.token };
      await store.saveCheckpoint({
        taskId: task.id,
        projectId: task.projectId,
        ownerSessionId: execution.ownerSessionId,
        lockToken: execution.lockToken,
        userRequest: "Translate the UI",
        completedSteps: ["updated locales/en.json"],
        remainingSteps: [],
        nextAction: "complete",
        changedFiles: ["locales/en.json"],
        git: {},
        tests: [],
        knownBlockers: [],
        agent: {},
      });
      for (const next of [
        "ANALYZING", "BLUEPRINT_PENDING", "BLUEPRINT_APPROVED", "WORKSPACE_READY",
        "IMPLEMENTATION_PENDING", "IMPLEMENTING", "VERIFICATION_PENDING", "VERIFYING", "REVIEW_PENDING",
      ]) {
        const moved = await directTasks.transitionTask(task.id, next as any, execution);
        expect(moved.ok).toBe(true);
      }
      const denied = await directTasks.transitionTask(task.id, "COMPLETED", execution);
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.reason).toContain("Localization quality gate blocked completion (MISSING)");
      expect(directTasks.getTask(task.id)?.status).toBe("REVIEW_PENDING");
      expect(await store.ownsTaskLock({ taskId: task.id, ...execution })).toBe(true);
    } finally {
      directPersistence.close();
      fs.rmSync(stateDirectory, { recursive: true, force: true });
    }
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
