#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { HybridMcpRepositoryManager } from "./repository-manager.js";
import { SqlPersistence } from "../core/persistence.js";
import { defaultOrchestrationStatePath, defaultPersistenceDbPath } from "../core/task-orchestration-store.js";
import { ApprovalManager } from "../security/approval-manager.js";

async function confirm(summary: string): Promise<boolean> {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("Interactive terminal required for repository mutation");
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    const expected = summary.startsWith("Clone ") ? "CLONE" : summary.startsWith("Fetch ") ? "FETCH" : "CHECKOUT";
    stdout.write("\nApproval required:\n" + summary + "\n\nType " + expected + " exactly to continue: ");
    return (await terminal.question("")).trim() === expected;
  } finally {
    terminal.close();
  }
}

async function openApprovalManager(): Promise<ApprovalManager> {
  const statePath = defaultOrchestrationStatePath();
  const persistence = new SqlPersistence({ dbPath: defaultPersistenceDbPath(statePath) });
  await persistence.init();
  return new ApprovalManager({ persistence, policyVersion: "1.0", defaultTtlMs: 3600_000 });
}

async function approvalCommand(action: string | undefined, id: string | undefined): Promise<number> {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("A local interactive terminal is required to decide approvals");
  const approvals = await openApprovalManager();
  const localUser = os.userInfo().username;
  if (action === "list") {
    const pending = approvals.listPendingApprovals();
    stdout.write(pending.length ? JSON.stringify(pending.map(({ id: approvalId, operation, target, arguments: args, purpose, expiresAt, userId }) =>
      ({ approvalId, operation, target, arguments: args, purpose, expiresAt, requestedFor: userId })), null, 2) + "\n" : "No pending approvals.\n");
    return 0;
  }
  if ((action !== "approve" && action !== "deny") || !id) {
    throw new Error("Usage: miz-mcp-manager approvals <list|approve|deny> [approval-id]");
  }
  const record = approvals.getApproval(id);
  if (!record) throw new Error("Approval not found: " + id);
  if (record.userId !== localUser) throw new Error("This approval belongs to a different local user");
  if (record.agentSessionId === localUser) throw new Error("Agent identity cannot approve its own operation");
  const decision = action === "approve" ? "approved" : "denied";
  const phrase = (action === "approve" ? "APPROVE " : "DENY ") + id;
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    stdout.write("\n" + decision.toUpperCase() + " approval:\n" + record.purpose + "\nTarget: " + record.target +
      "\nArguments: " + JSON.stringify(record.arguments) + "\nExpires: " + record.expiresAt +
      "\n\nType exactly: " + phrase + "\n> ");
    const answer = (await terminal.question("")).trim();
    if (answer !== phrase) {
      stdout.write("Approval decision cancelled; no state changed.\n");
      return 2;
    }
  } finally {
    terminal.close();
  }
  const result = await approvals.decideApproval(id, decision, localUser);
  if (!result.ok) throw new Error(result.reason);
  stdout.write("Approval " + result.record.id + " is now " + result.record.decision + ".\n");
  return 0;
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const [command, first, second] = argv;
  const projectRoot = path.resolve(__dirname, "../../..");
  const manager = new HybridMcpRepositoryManager({ projectRoot });
  try {
    switch (command) {
      case "list": {
        const records = await manager.listRepositories();
        stdout.write(records.length ? JSON.stringify(records, null, 2) + "\n" : "No managed repositories.\n");
        return 0;
      }
      case "inspect": {
        if (!first) throw new Error("Usage: miz-mcp-manager inspect <GitHub-URL>");
        stdout.write(JSON.stringify(await manager.inspectRepository(first), null, 2) + "\n");
        return 0;
      }
      case "clone": {
        if (!first) throw new Error("Usage: miz-mcp-manager clone <GitHub-URL> [branch-or-tag]");
        const record = await manager.cloneRepository(first, confirm, second ?? "main");
        stdout.write(JSON.stringify(record, null, 2) + "\n");
        stdout.write("Repository cloned without checkout. No dependency installation or code execution occurred.\n");
        return 0;
      }
      case "fetch": {
        if (!first || !second) throw new Error("Usage: miz-mcp-manager fetch <owner/repository> <branch-or-tag>");
        const record = await manager.fetchRepository(first, second, confirm);
        stdout.write(JSON.stringify(record, null, 2) + "\n");
        return 0;
      }
      case "checkout": {
        if (!first || !second) throw new Error("Usage: miz-mcp-manager checkout <owner/repository> <commit-or-ref>");
        const record = await manager.checkoutRepository(first, second, confirm);
        stdout.write(JSON.stringify(record, null, 2) + "\n");
        stdout.write("Checkout completed. Dependencies, build scripts and MCP server code were not executed.\n");
        return 0;
      }
      case "approvals":
        return await approvalCommand(first, second);
      case "help":
      case "--help":
      case undefined:
        stdout.write([
          "MIZ Hybrid MCP Manager",
          "  list",
          "  inspect <GitHub-URL>",
          "  clone <GitHub-URL> [branch-or-tag]",
          "  fetch <owner/repository> <branch-or-tag>",
          "  checkout <owner/repository> <commit-or-ref>",
          "  approvals list",
          "  approvals approve <approval-id>",
          "  approvals deny <approval-id>",
          "",
          "Approval decisions require a local TTY, the matching OS user, and an exact typed confirmation.",
          "The MCP mutation tools consume single-use ApprovalManager nonces after the human decision.",
          "Dependency installation, build and server launch remain unavailable until separately gated in a later phase.",
          "",
        ].join("\n"));
        return 0;
      default:
        throw new Error("Unknown command: " + command);
    }
  } catch (error) {
    stdout.write("Error: " + (error instanceof Error ? error.message : String(error)) + "\n");
    return 1;
  }
}

if (process.argv[1] && /(?:^|[\\/])cli\.(?:js|ts)$/i.test(process.argv[1])) {
  runCli().then((code) => { process.exitCode = code; }).catch((error: unknown) => {
    stdout.write("Fatal: " + (error instanceof Error ? error.message : String(error)) + "\n");
    process.exitCode = 1;
  });
}
