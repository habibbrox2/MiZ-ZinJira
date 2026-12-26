/**
 * Focused end-to-end integration test for the MCP broker approval path:
 * tool request -> approval creation -> human decision -> atomic consume ->
 * execution in a temporary Git repository.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it, expect } from "vitest";
import { SqlPersistence } from "../../src/core/persistence.js";
import { EventHandler } from "../../src/core/event-handler.js";
import { TaskManager } from "../../src/core/task-manager.js";
import { GitService } from "../../src/core/git-service.js";
import { ApprovalManager } from "../../src/security/approval-manager.js";
import { TaskOrchestrationStore } from "../../src/core/task-orchestration-store.js";
import { OpencodeIntegration } from "../../src/mcp/opencode-integration.js";

describe("MCP broker approval path", () => {
  it("requests approval, records a human decision, consumes the nonce atomically, and commits once in a temporary repository", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "miz-mcp-broker-approval-"));
    const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "miz-mcp-broker-state-"));
    const persistence = new SqlPersistence();

    try {
      await persistence.init();
      execFileSync("git", ["init"], { cwd: repo });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "Test User"], { cwd: repo });
      fs.writeFileSync(path.join(repo, "file.txt"), "approved content");
      execFileSync("git", ["add", "file.txt"], { cwd: repo });

      const orchestrationStore = new TaskOrchestrationStore({
        statePath: path.join(stateDirectory, "orchestration.json"),
      });
      const taskManager = new TaskManager({
        persistence,
        events: new EventHandler(),
        orchestrationStore,
      });
      const approvalManager = new ApprovalManager({
        persistence,
        policyVersion: "1.0",
        defaultTtlMs: 3600_000,
      });
      const integration = new OpencodeIntegration({
        taskManager,
        gitService: new GitService(),
        approvalManager,
        orchestrationStore,
        trustedHostAgentId: "zinjira",
      });

      // 1. Tool request creates a pending approval with bound claims.
      const request = await integration.callTool("miz.git.request_commit", {
        cwd: repo,
        message: "broker approved commit",
        taskId: "task_broker_e2e",
        userId: "user_1",
        sessionId: "sess_1",
      });
      expect(request.ok).toBe(true);
      const { approvalId, nonce, decision } = request.data as {
        approvalId: string;
        nonce: string;
        decision: string;
      };
      expect(decision).toBe("pending");

      const created = approvalManager.getApproval(approvalId);
      expect(created).toMatchObject({
        id: approvalId,
        nonce,
        decision: "pending",
        userId: "user_1",
        sessionId: "sess_1",
        taskId: "task_broker_e2e",
        projectId: "default",
        agentSessionId: "mcp-session",
        operation: "git.commit",
        target: repo,
        arguments: ["-m", "broker approved commit"],
        workingDirectory: repo,
      });
      expect(approvalManager.listPendingApprovals("task_broker_e2e")).toHaveLength(1);

      // 2. Human decision approves the request.
      const decided = await integration.callTool("miz.decide_approval", {
        approvalId,
        decision: "approved",
        decidedBy: "user_1",
      });
      expect(decided.ok).toBe(true);
      expect(approvalManager.getApproval(approvalId)?.decision).toBe("approved");
      expect(approvalManager.listPendingApprovals("task_broker_e2e")).toHaveLength(0);

      // 3. Execute consumes the approval atomically and runs the Git commit.
      const executed = await integration.callTool("miz.git.execute", {
        approvalId,
        nonce,
        operation: "commit",
        cwd: repo,
      });
      expect(executed.ok).toBe(true);
      expect(approvalManager.getApproval(approvalId)?.decision).toBe("consumed");

      const log = execFileSync("git", ["log", "--oneline"], { cwd: repo, encoding: "utf8" });
      expect(log).toContain("broker approved commit");
      const commitCount = execFileSync("git", ["rev-list", "--count", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      expect(commitCount).toBe("1");

      // 4. Replay cannot consume the approval again or create a second commit.
      const replay = await integration.callTool("miz.git.execute", {
        approvalId,
        nonce,
        operation: "commit",
        cwd: repo,
      });
      expect(replay.ok).toBe(false);
      expect(replay.error).toContain("not approved");
      const countAfterReplay = execFileSync("git", ["rev-list", "--count", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      expect(countAfterReplay).toBe("1");
    } finally {
      persistence.close();
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(stateDirectory, { recursive: true, force: true });
    }
  });
});
