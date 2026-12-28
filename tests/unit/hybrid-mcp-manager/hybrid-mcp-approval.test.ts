import { afterEach, describe, expect, it } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { SqlPersistence } from "../../../src/core/persistence.js";
import { ApprovalManager } from "../../../src/security/approval-manager.js";
import { HybridMcpRepositoryManager } from "../../../src/hybrid-mcp-manager/repository-manager.js";
import { HybridMcpTools } from "../../../src/mcp/hybrid-mcp-tools.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function createRoot(): string {
  const root = fs.mkdtempSync(path.join(tmpdir(), "miz-hybrid-approval-"));
  roots.push(root);
  return root;
}

describe("Hybrid MCP ApprovalManager integration", () => {
  it("creates a user-bound pending clone approval without cloning", async () => {
    const root = createRoot();
    const persistence = new SqlPersistence();
    await persistence.init();
    const approvals = new ApprovalManager({ persistence, policyVersion: "1.0", defaultTtlMs: 60_000 });
    const manager = new HybridMcpRepositoryManager({ storageRoot: path.join(root, "manager") });
    const tools = new HybridMcpTools(manager, "zinjira", approvals);

    const result = await tools.callTool("miz.mcp.repository.clone.request", {
      url: "https://github.com/Example/Repo",
      ref: "main",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as { approvalId: string; nonce: string; decision: string; operation: string };
    expect(data.decision).toBe("pending");
    expect(data.operation).toBe("clone");
    const record = approvals.getApproval(data.approvalId);
    expect(record?.operation).toBe("mcp.repository.clone");
    expect(record?.userId).toBe(os.userInfo().username);
    expect(record?.agentSessionId).toBe("zinjira");
    expect(record?.arguments).toEqual(["https://github.com/Example/Repo.git", "main"]);
    expect(fs.existsSync(path.join(root, "manager"))).toBe(false);
  });

  it("does not execute a pending approval or accept a forged nonce", async () => {
    const root = createRoot();
    const persistence = new SqlPersistence();
    await persistence.init();
    const approvals = new ApprovalManager({ persistence, policyVersion: "1.0", defaultTtlMs: 60_000 });
    const manager = new HybridMcpRepositoryManager({ storageRoot: path.join(root, "manager") });
    const tools = new HybridMcpTools(manager, "zinjira", approvals);
    const requested = await tools.callTool("miz.mcp.repository.clone.request", { url: "https://github.com/Example/Repo" });
    if (!requested.ok) throw new Error(requested.error);
    const data = requested.data as { approvalId: string; nonce: string };
    const denied = await tools.callTool("miz.mcp.repository.operation.execute", {
      approvalId: data.approvalId, nonce: "0".repeat(32), operation: "clone",
    });
    expect(denied.ok).toBe(false);
    expect(approvals.getApproval(data.approvalId)?.decision).toBe("pending");
    expect(fs.existsSync(path.join(root, "manager"))).toBe(false);
  });

  it("fails closed when the approval broker is not wired", async () => {
    const root = createRoot();
    const manager = new HybridMcpRepositoryManager({ storageRoot: path.join(root, "manager") });
    const tools = new HybridMcpTools(manager, "zinjira");
    const result = await tools.callTool("miz.mcp.repository.clone.request", { url: "https://github.com/Example/Repo" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("ApprovalManager");
    expect(fs.existsSync(path.join(root, "manager"))).toBe(false);
  });
});
