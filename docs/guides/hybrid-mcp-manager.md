# MIZ Hybrid MCP Manager

## Purpose

Manage GitHub-hosted MCP repositories from the MIZ local project. The initial implementation provides a CLI for approved repository operations and read-only MCP catalog tools.

Default storage:
`runtime/hybrid-mcp-manager/`

- `repositories/` — managed Git working copies
- `repositories.json` — local repository registry

The runtime directory is already excluded by the repository .gitignore.

## CLI

After building MIZ:

```powershell
node .\dist\src\hybrid-mcp-manager\cli.js help
node .\dist\src\hybrid-mcp-manager\cli.js list
node .\dist\src\hybrid-mcp-manager\cli.js inspect https://github.com/OWNER/REPOSITORY
node .\dist\src\hybrid-mcp-manager\cli.js clone https://github.com/OWNER/REPOSITORY main
node .\dist\src\hybrid-mcp-manager\cli.js fetch owner/repository main
node .\dist\src\hybrid-mcp-manager\cli.js checkout owner/repository main
```

Clone, fetch, and checkout require an exact typed confirmation. Clone uses `--no-checkout` and disables submodules. Fetch updates Git objects only; it does not merge or update the working tree. Checkout is a separate approved operation.

## MCP tools and approvals

Read-only tools:

- `miz.mcp.repositories.list`
- `miz.mcp.repository.inspect`

Approval-request tools:

- `miz.mcp.repository.clone.request`
- `miz.mcp.repository.fetch.request`
- `miz.mcp.repository.checkout.request`
- `miz.mcp.repository.operation.execute`

Mutation requests create a pending record in the existing MIZ ApprovalManager. The local approval CLI uses the current OS account, requires a real interactive TTY, displays the operation target and arguments, and requires an exact `APPROVE <id>` or `DENY <id>` confirmation. The MCP execute tool consumes the approval nonce once and rechecks task, project, agent, operation, target, arguments, working directory and policy version.

Example flow:

1. Zinjira calls the relevant `*.request` tool and receives an approval ID and one-time nonce.
2. The local user runs `node dist/src/hybrid-mcp-manager/cli.js approvals list`.
3. The user reviews and runs `node dist/src/hybrid-mcp-manager/cli.js approvals approve <approval-id>` (or `deny`).
4. Zinjira calls `miz.mcp.repository.operation.execute` with the approval ID, nonce and exact operation.

The project Zinjira agent file contains exact tool action names; no wildcard MIZ allow rule was added. Global OpenCode permissions were not changed. The global `miz*` / `miz_*` deny rules may still override or block these agent-level allows; runtime permission precedence must be verified before enabling the tools in a live OpenCode session.

Dependency installation, build execution and MCP server launch are not yet enabled. They require separate runtime-specific approvals and health-check/rollback implementation.

## Runtime detection

The detector reads manifests only and can identify Node.js, Python, Go, Rust, .NET, and PHP. Suggested commands are informational; the manager does not execute them.

## Security boundaries

- Only credential-free HTTPS GitHub repository URLs are accepted.
- Repository paths are derived from validated owner/repository names under the managed root.
- Reparse points in managed paths and linked registry files are rejected.
- Git is spawned with argument arrays and `shell: false`; interactive prompts and configured credential helpers are disabled.
- System/global Git configuration is isolated for manager operations, and Git hooks are redirected to a verified empty directory.
- Clone does not checkout files or initialize submodules.
- Fetch and checkout require explicit interactive CLI confirmation.
- No dependency installation, build, MCP server execution, automatic pull, commit, push, merge, or deletion is implemented in this initial stage.
- Host-native execution is not an OS security boundary. Do not use this manager to execute untrusted repositories without separate review and approval.

## Current limitations / next phase

1. Bind MCP clone/fetch/checkout requests to the existing MIZ approval broker.
2. Add runtime-specific dependency and build plans with hash/lockfile review.
3. Add explicit, approval-gated MCP server launch, health check, stop, and rollback.
4. Add a pinned commit and signature/provenance verification workflow.
5. Add exact Zinjira permission rules only after the above tools pass security tests.
