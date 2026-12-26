# MIZ Configuration Reference

MIZ is configured through source files and environment variables. There is no runtime configuration UI in this MVP release; edit the files directly and restart.

## TypeScript (`tsconfig.json`)

Strict TypeScript with `NodeNext` module resolution. Source lives in `src/`, tests in `tests/`.

```json
{
  "compilerOptions": {
    "strict": true,
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "target": "ES2022",
    "rootDir": ".",
    "outDir": "./dist"
  }
}
```

## Package (`package.json`)

Runtime dependencies:

| Package | Version | Purpose |
|---|---|---|
| sql.js | 1.17.0 | Pure-JS SQLite metadata store (no native build tooling) |
| uuid | 11.1.1 | Task, approval, and nonce IDs |
| zod | 3.25.76 | Schema validation for blueprints |
| @modelcontextprotocol/sdk | 1.32.2 | MCP server for OpenCode Desktop integration |

Dev dependencies:

| Package | Version | Purpose |
|---|---|---|
| typescript | 5.9.3 | Type checking |
| tsx | 4.23.15 | Run TypeScript without a build step |
| vitest | 2.1.9 | Unit test runner |
| @vitest/coverage-v8 | 2.1.9 | Test coverage |

## Scripts

```powershell
pnpm run build     # tsc build to dist/
pnpm run dev       # Run Zinjira via tsx
pnpm run test      # vitest run
pnpm run lint      # tsc --noEmit (type check)
```

## Environment variables

| Variable | Purpose | Default |
|---|---|---|
| `MADE_IN_ZINJIRA_OPENCODE_PATH` | Path to the OpenCode executable | `opencode` (resolved via PATH) |
| `MADE_IN_ZINJIRA_CODEX_PATH` | Path to the Codex CLI executable | `codex` (resolved via PATH) |
| `MADE_IN_ZINJIRA_CODEX_MODEL` | Codex model passed with `-m` (for example `deepseek-chat` or `deepseek-reasoner`) | unset (Codex default) |
| `MADE_IN_ZINJIRA_CODEX_MODEL_PROVIDER` | Codex provider id used in `model_provider` and `model_providers.<id>` config overrides | unset (Codex default) |
| `MADE_IN_ZINJIRA_CODEX_BASE_URL` | OpenAI-compatible base URL for the configured Codex provider | unset |
| `MADE_IN_ZINJIRA_CODEX_API_KEY_ENV` | Environment variable name that stores the provider API key | `DEEPSEEK_API_KEY` for the `deepseek` provider, otherwise `OPENAI_API_KEY` |
| `MADE_IN_ZINJIRA_CODEX_API_KEY` | API key value injected into the configured environment variable | unset (inherited from the process environment) |
| `MADE_IN_ZINJIRA_CODEX_WIRE_API` | Codex wire API value (`chat` or `responses`) | `chat` for `deepseek`, otherwise unset |
| `MADE_IN_ZINJIRA_CODEX_PROFILE` | Codex profile selected with `-p` | unset |
| `MADE_IN_ZINJIRA_CODEX_CONFIG_OVERRIDES` | JSON object of additional Codex `-c key=value` overrides | unset |
| `MADE_IN_ZINJIRA_CLAUDE_PATH` | Path to the Claude Code CLI executable | `claude` (resolved via PATH) |
| `MIZ_MCP_HOST_AGENT_ID` | Trusted host identity passed by the MCP server wiring. Used only when a tool call omits `agentId`. | `zinjira` |
| `MIZ_ALLOW_LEGACY_OPENCODE_ALIAS` | Set to `true` to allow the legacy `opencode`/`opencode-agent` aliases at the MCP and plugin boundaries. | unset (disabled) |
| `MIZ_PLUGIN_AGENT_ID` | Fallback identity used by the OpenCode plugin when an event does not carry an agent label. Must resolve to Zinjira. | unset (fail closed) |

Legacy variables `SPECWEFT_OPENCODE_PATH`, `SPECWEFT_CODEX_PATH`, and `SPECWEFT_CLAUDE_PATH` are still accepted when the new variable is unset. The `SPECWEFT_CODEX_*` aliases are also accepted for the Codex model, provider, base URL, API key, wire API, profile, and override settings.

Codex DeepSeek example:

```powershell
$env:MADE_IN_ZINJIRA_CODEX_MODEL = "deepseek-chat"
$env:MADE_IN_ZINJIRA_CODEX_MODEL_PROVIDER = "deepseek"
$env:MADE_IN_ZINJIRA_CODEX_BASE_URL = "https://api.deepseek.com/v1"
$env:DEEPSEEK_API_KEY = "sk-..."
```

The adapter passes these values to Codex through `-m` and `-c model_provider=...` / `model_providers.deepseek.*` overrides. MIZ does not hardcode provider credentials.
Agent child processes receive both `MADE_IN_ZINJIRA_TASK_ID` / `MADE_IN_ZINJIRA_AGENT_SESSION_ID` (plus `MADE_IN_ZINJIRA_AGENT_ROLE` for Codex and Claude, set to `planner` or `reviewer` from the optional `role` input) and the legacy `SPECWEFT_*` names. Codex defaults to `planner`; Claude defaults to `reviewer`.

## Policy engine defaults

The `PolicyEngine` is constructed in `src/mcp/server.ts` with a default-DENY posture. In this MVP the allowlist, excluded paths, operation rules, command policies, and agent permissions are empty by default — meaning **all operations are denied** until you configure them.

To allow an operation, add entries to the policy config in `src/mcp/server.ts`:

```ts
const policyEngine = new PolicyEngine({
  defaultDecision: "DENY",
  projectAllowlist: [
    { id: "allow_1", pathPrefix: "C:\\Path\\To\\Your\\Project", description: "My project" },
  ],
  excludedPaths: [
    { id: "excl_1", path: "C:\\Path\\To\\Your\\Project\\secrets", reason: "Secrets directory" },
  ],
  operationRules: [
    { id: "rule_1", operation: "file.write", effect: "ALLOW", reason: "Approved file writes", enabled: true },
  ],
  commandPolicies: [
    {
      id: "cmd_1",
      executable: "node",
      allowedArguments: ["--version"],
      allowedWorkingDirectory: "C:\\Path\\To\\Your\\Project",
    },
  ],
  agentPermissions: [
    {
      agent: "opencode",
      allowedOperations: ["file.write", "terminal.execute"],
      allowedProjects: ["proj_1"],
      requiresApprovalFor: ["file.write", "terminal.execute"],
    },
  ],
  sessionExpiryMs: 3600_000,
});
```

## Approval defaults

- Default approval TTL: 1 hour (3,600,000 ms)
- Approvals are single-use (maxUses: 1)
- Default policy decision: DENY
- File deletion is disabled by default

## Dashboard defaults

- Dashboard binds to `127.0.0.1` only (loopback)
- Session TTL: 30 minutes
- Session cookie: HttpOnly, SameSite=Strict
- Rate limit: 100 requests per minute per IP
- Audit log: metadata-only (no secrets or full file contents)

## Data locations

- Metadata: in-memory SQLite (sql.js), exportable via `persistence.export()`
- Task workspaces: `runtime/tasks/<task-id>/`
- No external database, cloud service, or background server is used.
