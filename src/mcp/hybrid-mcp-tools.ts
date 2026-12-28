import os from "node:os";
import { authorizeAgentExecution } from "../agents/zinjira/agent-policy.js";
import type { ApprovalManager } from "../security/approval-manager.js";
import { HybridMcpRepositoryManager } from "../hybrid-mcp-manager/repository-manager.js";
import { parseGitHubRepositoryUrl, resolveRepositoryPath, validateGitRef } from "../hybrid-mcp-manager/repository-url.js";

const PROJECT_ID = "miz-hybrid-mcp-manager";
const TASK_ID = "hybrid-mcp-manager";
const SESSION_ID = "miz-local-approval-session";
type RepositoryOperation = "clone" | "fetch" | "checkout";
const APPROVAL_OPERATION = {
  clone: "mcp.repository.clone",
  fetch: "mcp.repository.fetch",
  checkout: "mcp.repository.checkout",
} as const;

export class HybridMcpTools {
  constructor(
    private readonly manager: HybridMcpRepositoryManager,
    private readonly trustedAgentId: string | undefined,
    private readonly approvalManager?: ApprovalManager,
  ) {}

  getTools() {
    return [
      { name: "miz.mcp.repositories.list", description: "List managed GitHub repositories (read-only).", inputSchema: { type: "object" as const, properties: {} } },
      { name: "miz.mcp.repository.inspect", description: "Inspect a GitHub repository URL and local copy without cloning or executing code.", inputSchema: { type: "object" as const, properties: { url: { type: "string", maxLength: 2048 } }, required: ["url"] } },
      { name: "miz.mcp.repository.clone.request", description: "Request human approval to clone a GitHub repository without checkout or submodules.", inputSchema: { type: "object" as const, properties: { url: { type: "string", maxLength: 2048 }, ref: { type: "string", maxLength: 128 } }, required: ["url"] } },
      { name: "miz.mcp.repository.fetch.request", description: "Request human approval to fetch remote Git objects only.", inputSchema: { type: "object" as const, properties: { repositoryId: { type: "string", maxLength: 256 }, ref: { type: "string", maxLength: 128 } }, required: ["repositoryId", "ref"] } },
      { name: "miz.mcp.repository.checkout.request", description: "Request separate human approval to checkout an already-fetched ref in detached mode.", inputSchema: { type: "object" as const, properties: { repositoryId: { type: "string", maxLength: 256 }, ref: { type: "string", maxLength: 128 } }, required: ["repositoryId", "ref"] } },
      { name: "miz.mcp.repository.operation.execute", description: "Consume an approved single-use MIZ approval and execute its bound clone, fetch, or checkout operation.", inputSchema: { type: "object" as const, properties: { approvalId: { type: "string", maxLength: 128 }, nonce: { type: "string", minLength: 32, maxLength: 128 }, operation: { type: "string", enum: ["clone", "fetch", "checkout"] } }, required: ["approvalId", "nonce", "operation"] } },
    ];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
    const authorization = authorizeAgentExecution({ projectId: PROJECT_ID, taskId: TASK_ID, agentId: this.trustedAgentId, action: "mcp" });
    if (!authorization.allowed) return { ok: false, error: authorization.reason };
    try {
      if (name === "miz.mcp.repositories.list") return { ok: true, data: await this.manager.listRepositories() };
      if (name === "miz.mcp.repository.inspect") {
        if (typeof args.url !== "string") return { ok: false, error: "url must be a string" };
        return { ok: true, data: await this.manager.inspectRepository(args.url) };
      }
      if (name === "miz.mcp.repository.clone.request") {
        if (typeof args.url !== "string") return { ok: false, error: "url must be a string" };
        const ref = validateGitRef(typeof args.ref === "string" ? args.ref : "main");
        const parsed = parseGitHubRepositoryUrl(args.url);
        const target = resolveRepositoryPath(this.manager.repositoriesRoot, parsed.owner, parsed.name);
        const inspection = await this.manager.inspectRepository(parsed.url);
        if (inspection.existsLocally || inspection.registered) return { ok: false, error: "Repository already exists or is registered; inspect it before proceeding" };
        return { ok: true, data: await this.createApproval("clone", target, [parsed.url, ref], "Clone " + parsed.url + " into " + target + " (no checkout, no submodules)") };
      }
      if (name === "miz.mcp.repository.fetch.request" || name === "miz.mcp.repository.checkout.request") {
        const operation: RepositoryOperation = name.endsWith(".fetch.request") ? "fetch" : "checkout";
        if (typeof args.repositoryId !== "string" || typeof args.ref !== "string") return { ok: false, error: "repositoryId and ref must be strings" };
        const ref = validateGitRef(args.ref);
        const record = (await this.manager.listRepositories()).find((item) => item.id === args.repositoryId);
        if (!record) return { ok: false, error: "Repository is not registered" };
        return { ok: true, data: await this.createApproval(operation, record.localPath, [record.id, ref], operation + " " + ref + " for " + record.url + " at " + record.localPath) };
      }
      if (name === "miz.mcp.repository.operation.execute") return await this.executeApprovedOperation(args);
      return { ok: false, error: "Unknown Hybrid MCP Manager tool: " + name };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async createApproval(operation: RepositoryOperation, target: string, operationArguments: readonly string[], purpose: string) {
    if (!this.approvalManager || !this.trustedAgentId) throw new Error("Hybrid MCP mutation is disabled: ApprovalManager and trusted Zinjira identity are required");
    const userId = os.userInfo().username;
    if (!userId || userId.toLowerCase() === this.trustedAgentId.toLowerCase()) throw new Error("A distinct local human approval identity is required");
    const record = await this.approvalManager.createApproval({
      userId, sessionId: SESSION_ID, taskId: TASK_ID, projectId: PROJECT_ID,
      agentSessionId: this.trustedAgentId, policyVersion: "1.0",
      operation: APPROVAL_OPERATION[operation], target, arguments: operationArguments,
      workingDirectory: this.manager.storageRoot, purpose,
      riskSummary: "Changes a managed Git repository. A separate local human approval is required; the nonce is single-use.",
      ttlMs: 15 * 60_000,
    });
    return {
      approvalId: record.id, nonce: record.nonce, decision: record.decision,
      operation, target, expiresAt: record.expiresAt,
      humanApprovalCommand: "node dist/src/hybrid-mcp-manager/cli.js approvals approve " + record.id,
    };
  }

  private async executeApprovedOperation(args: Record<string, unknown>): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
    if (!this.approvalManager || !this.trustedAgentId) return { ok: false, error: "ApprovalManager and trusted Zinjira identity are required" };
    const { approvalId, nonce, operation } = args;
    if (typeof approvalId !== "string" || typeof nonce !== "string" || !["clone", "fetch", "checkout"].includes(String(operation))) return { ok: false, error: "approvalId, nonce and a supported operation are required" };
    const kind = operation as RepositoryOperation;
    const approval = this.approvalManager.getApproval(approvalId);
    if (!approval) return { ok: false, error: "Approval not found" };
    const userId = os.userInfo().username;
    if (approval.userId !== userId || approval.agentSessionId !== this.trustedAgentId || approval.projectId !== PROJECT_ID ||
        approval.taskId !== TASK_ID || approval.operation !== APPROVAL_OPERATION[kind] || approval.workingDirectory !== this.manager.storageRoot) {
      return { ok: false, error: "Approval binding does not match this local Zinjira operation" };
    }
    const consumed = await this.approvalManager.consumeApproval(approvalId, nonce, {
      taskId: TASK_ID, projectId: PROJECT_ID, agentSessionId: this.trustedAgentId,
      operation: APPROVAL_OPERATION[kind], target: approval.target, arguments: approval.arguments,
      workingDirectory: this.manager.storageRoot, policyVersion: "1.0", decidedBy: userId,
    });
    if (!consumed.ok) return { ok: false, error: consumed.reason };
    if (kind === "clone") {
      const [url, ref] = approval.arguments;
      return { ok: true, data: await this.manager.cloneRepository(url, async () => true, ref) };
    }
    const [repositoryId, ref] = approval.arguments;
    if (kind === "fetch") return { ok: true, data: await this.manager.fetchRepository(repositoryId, ref, async () => true) };
    return { ok: true, data: await this.manager.checkoutRepository(repositoryId, ref, async () => true) };
  }
}
