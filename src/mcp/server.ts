#!/usr/bin/env node
/**
 * MIZ MCP server - stdio transport for OpenCode Desktop integration.
 *
 * Each stdio client gets its own process, but all processes share a durable
 * SQL metadata database and a separately locked task-orchestration state file.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { SqlPersistence } from "../core/persistence.js";
import { EventHandler } from "../core/event-handler.js";
import { TaskManager } from "../core/task-manager.js";

import { GitService } from "../core/git-service.js";
import {
  TaskOrchestrationStore,
  defaultOrchestrationStatePath,
  defaultPersistenceDbPath,
} from "../core/task-orchestration-store.js";
import { ApprovalManager } from "../security/approval-manager.js";
import { OpencodeIntegration } from "./opencode-integration.js";
import { ZINJIRA_AGENT_ID } from "../agents/zinjira/agent-policy.js";
import { LocalizationGateService, createLocalizationCompletionGuard } from "../localization/quality-gate.js";
import { HybridMcpRepositoryManager } from "../hybrid-mcp-manager/repository-manager.js";
import { HybridMcpTools } from "./hybrid-mcp-tools.js";


async function main() {
  const orchestrationStatePath = defaultOrchestrationStatePath();
  const persistence = new SqlPersistence({
    dbPath: defaultPersistenceDbPath(orchestrationStatePath),
  });
  await persistence.init();

  const orchestrationStore = new TaskOrchestrationStore({
    statePath: orchestrationStatePath,
  });
  await orchestrationStore.recoverExpiredLeases();

  const events = new EventHandler();
  const localizationGate = new LocalizationGateService();
  const taskManager = new TaskManager({
    persistence,
    events,
    orchestrationStore,
    completionGuard: createLocalizationCompletionGuard(localizationGate, orchestrationStore),
  });

  // Reconcile non-terminal SQL tasks with the persistent queue. Interrupted
  // implementation/verification tasks are paused, never silently restarted.
  const queueEntries = await orchestrationStore.listQueue();
  const queuedIds = new Set(queueEntries.map((entry) => entry.taskId));
  for (const task of taskManager.listTasks()) {
    if (["COMPLETED", "FAILED", "CANCELLED"].includes(task.status)) continue;
    if (queuedIds.has(task.id)) continue;
    const interrupted = ["IMPLEMENTING", "VERIFYING", "REVIEW_PENDING"].includes(task.status);
    await orchestrationStore.enqueue({
      taskId: task.id,
      projectId: task.projectId,
      title: task.title,
      description: task.description,
      status: interrupted ? "paused" : "queued",
    });
  }

  const gitService = new GitService();
  const approvalManager = new ApprovalManager({
    persistence,
    policyVersion: "1.0",
    defaultTtlMs: 3600_000,
  });
  // Trusted host identity is supplied explicitly by this wiring. Missing
  // agentId in tool arguments uses this identity; it never defaults to the
  // legacy opencode alias. Legacy alias support needs explicit configuration.
  const trustedHostAgentId = process.env.MIZ_MCP_HOST_AGENT_ID?.trim() || ZINJIRA_AGENT_ID;
  const allowLegacyOpencodeAlias = process.env.MIZ_ALLOW_LEGACY_OPENCODE_ALIAS === "true";
  const integration = new OpencodeIntegration({
    taskManager,
    gitService,
    approvalManager,
    orchestrationStore,
    trustedHostAgentId,
    allowLegacyOpencodeAlias,
    localizationGate,
  });

  const hybridManager = new HybridMcpRepositoryManager({
    projectRoot: process.cwd(),
  });
  const hybridTools = new HybridMcpTools(hybridManager, trustedHostAgentId, approvalManager);

  const server = new Server(
    { name: "miz", version: "0.3.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...integration.getTools(), ...hybridTools.getTools()],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const input = args && typeof args === "object" && !Array.isArray(args)
      ? args as Record<string, unknown>
      : {};
    const result = name.startsWith("miz.mcp.")
      ? await hybridTools.callTool(name, input)
      : name === "miz.finish"
      ? await integration.callTool(name as string, input)
      : await integration.callTool(name as string, input);
    if (result.ok) {
      return {
        content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
      };
    }
    return {
      isError: true,
      content: [{ type: "text", text: result.error ?? "Unknown error" }],
    };
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("MIZ MCP server failed:", err);
  process.exit(1);
});
