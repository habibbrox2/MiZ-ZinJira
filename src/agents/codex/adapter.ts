/**
 * MIZ Codex CLI agent adapter.
 *
 * Adapts the OpenAI Codex CLI (`codex`) to the AgentAdapter contract.
 * Codex is an optional Planner or Reviewer (non-execution role). As Planner it
 * produces a specification only; as Reviewer it inspects the task diff. It must
 * not edit files, run implementation commands, or change Git state.
 *
 * Uses argument arrays (never shell concatenation), captures exit code /
 * bounded stdout/stderr / duration, and enforces timeout + cancellation.
 *
 * Codex CLI interface (verified on ALIF-HOME, codex-cli 0.174.0):
 *   `codex <prompt>`        — non-interactive execution with prompt as arg
 *   `codex --version`       — version detection
 *   `codex --help`          — interface validation
 *
 * Exact CLI flags are resolved at runtime via validateInterface().
 */

import { spawn, type ChildProcess, execFileSync } from "node:child_process";
import {
  AgentAdapter,
  AgentKind,
  type AgentCapabilities,
  type AgentStartInput,
  type AgentResult,
} from "../base.js";

export type { AgentResult };

function extractCodexThreadId(output: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line) as {
        type?: unknown;
        thread_id?: unknown;
        threadId?: unknown;
      };
      if (event.type === "thread.started" && typeof event.thread_id === "string") {
        return event.thread_id;
      }
      if (typeof event.threadId === "string") return event.threadId;
    } catch {
      // Ignore non-JSON diagnostics.
    }
  }
  return undefined;
}

export interface CodexProviderConfig {
  /** Provider id used in Codex config (for example "deepseek"). */
  id?: string;
  provider?: string;
  providerId?: string;
  /** Display name written to `model_providers.<id>.name`. */
  name?: string;
  displayName?: string;
  /** OpenAI-compatible base URL written to `model_providers.<id>.base_url`. */
  baseUrl?: string;
  baseURL?: string;
  base_url?: string;
  /** Environment variable that stores the provider API key. */
  envKey?: string;
  env_key?: string;
  apiKeyEnv?: string;
  apiKeyEnvVar?: string;
  apiKeyVariable?: string;
  /** Codex wire API value, for example "chat" or "responses". */
  wireApi?: string;
  wire_api?: string;
  /** Additional Codex config overrides. */
  config?: Record<string, string | number | boolean>;
  configOverrides?: Record<string, string | number | boolean>;
  overrides?: Record<string, string | number | boolean>;
}

export interface CodexAdapterOptions {
  /** Path to the codex executable. Defaults to resolving "codex" on PATH. */
  executablePath?: string;
  /** Model passed to Codex with `-m`. */
  model?: string;
  modelId?: string;
  /** Provider id or full provider configuration. */
  provider?: string | CodexProviderConfig;
  providerId?: string;
  providerName?: string;
  displayName?: string;
  baseUrl?: string;
  baseURL?: string;
  base_url?: string;
  envKey?: string;
  env_key?: string;
  apiKeyEnv?: string;
  apiKeyEnvVar?: string;
  apiKeyVariable?: string;
  wireApi?: string;
  wire_api?: string;
  /** Codex profile selected with `-p`. */
  profile?: string;
  /** API key value to inject into the provider's configured environment variable. */
  apiKey?: string;
  /** Additional Codex config overrides. */
  config?: Record<string, string | number | boolean>;
  configOverrides?: Record<string, string | number | boolean>;
  overrides?: Record<string, string | number | boolean>;
}

export class CodexAdapter implements AgentAdapter {
  readonly kind: AgentKind = "codex";
  readonly executablePath: string;
  readonly capabilities: AgentCapabilities = {
    supportsJsonOutput: true,
    supportsNonInteractive: true,
    supportsTimeout: true,
    supportsCancellation: true,
    // Native resume arguments are implemented, but real CLI E2E has not yet
    // been validated. Keep capability false until that test is completed.
    supportsSessionResume: false,
  };

  private running = new Map<string, { proc: ChildProcess; resolve?: (v: void) => void }>();

  readonly model?: string;
  readonly providerId?: string;
  readonly providerName?: string;
  readonly baseUrl?: string;
  readonly envKey?: string;
  readonly wireApi?: string;
  readonly profile?: string;
  readonly apiKey?: string;
  readonly configOverrides: Record<string, string | number | boolean>;

  constructor(options: CodexAdapterOptions = {}) {
    this.executablePath =
      options.executablePath ??
      process.env.MADE_IN_ZINJIRA_CODEX_PATH ??
      process.env.SPECWEFT_CODEX_PATH ?? // Legacy alias
      "codex";

    const providerConfig = typeof options.provider === "string"
      ? { id: options.provider }
      : (options.provider ?? {});

    const model = options.model ?? options.modelId ?? this.envValue(
      "MADE_IN_ZINJIRA_CODEX_MODEL",
      "SPECWEFT_CODEX_MODEL",
      "MIZ_CODEX_MODEL",
      "CODEX_MODEL",
    );
    const providerId = providerConfig.id ?? providerConfig.provider ?? providerConfig.providerId ??
      options.providerId ?? this.envValue(
        "MADE_IN_ZINJIRA_CODEX_MODEL_PROVIDER",
        "MADE_IN_ZINJIRA_CODEX_PROVIDER",
        "SPECWEFT_CODEX_MODEL_PROVIDER",
        "SPECWEFT_CODEX_PROVIDER",
        "MIZ_CODEX_MODEL_PROVIDER",
        "MIZ_CODEX_PROVIDER",
        "CODEX_MODEL_PROVIDER",
        "CODEX_PROVIDER",
      ) ?? (this.envValue("MADE_IN_ZINJIRA_CODEX_BASE_URL", "MADE_IN_ZINJIRA_CODEX_PROVIDER_BASE_URL")?.toLowerCase().includes("deepseek") ? "deepseek" : undefined);

    const baseUrl = providerConfig.baseUrl ?? providerConfig.baseURL ?? providerConfig.base_url ??
      options.baseUrl ?? options.baseURL ?? options.base_url ?? this.envValue(
        "MADE_IN_ZINJIRA_CODEX_BASE_URL",
        "MADE_IN_ZINJIRA_CODEX_PROVIDER_BASE_URL",
        "SPECWEFT_CODEX_BASE_URL",
        "SPECWEFT_CODEX_PROVIDER_BASE_URL",
        "MIZ_CODEX_BASE_URL",
        "MIZ_CODEX_PROVIDER_BASE_URL",
        "CODEX_BASE_URL",
        "CODEX_PROVIDER_BASE_URL",
      );
    const envKey = providerConfig.envKey ?? providerConfig.env_key ?? providerConfig.apiKeyEnv ??
      providerConfig.apiKeyEnvVar ?? providerConfig.apiKeyVariable ??
      options.envKey ?? options.env_key ?? options.apiKeyEnv ?? options.apiKeyEnvVar ?? options.apiKeyVariable ??
      this.envValue(
        "MADE_IN_ZINJIRA_CODEX_API_KEY_ENV",
        "MADE_IN_ZINJIRA_CODEX_PROVIDER_ENV_KEY",
        "SPECWEFT_CODEX_API_KEY_ENV",
        "SPECWEFT_CODEX_PROVIDER_ENV_KEY",
        "MIZ_CODEX_API_KEY_ENV",
        "MIZ_CODEX_PROVIDER_ENV_KEY",
        "CODEX_API_KEY_ENV",
        "CODEX_PROVIDER_ENV_KEY",
      ) ?? (providerId?.toLowerCase() === "deepseek" ? "DEEPSEEK_API_KEY" : "OPENAI_API_KEY");

    const wireApi = providerConfig.wireApi ?? providerConfig.wire_api ??
      options.wireApi ?? options.wire_api ?? this.envValue(
        "MADE_IN_ZINJIRA_CODEX_WIRE_API",
        "MADE_IN_ZINJIRA_CODEX_PROVIDER_WIRE_API",
        "SPECWEFT_CODEX_WIRE_API",
        "MIZ_CODEX_WIRE_API",
        "CODEX_WIRE_API",
      ) ?? (providerId?.toLowerCase() === "deepseek" ? "chat" : undefined);

    const providerName = providerConfig.name ?? providerConfig.displayName ??
      options.providerName ?? options.displayName ?? this.envValue(
        "MADE_IN_ZINJIRA_CODEX_PROVIDER_NAME",
        "SPECWEFT_CODEX_PROVIDER_NAME",
        "MIZ_CODEX_PROVIDER_NAME",
        "CODEX_PROVIDER_NAME",
      ) ?? (providerId ? providerId.charAt(0).toUpperCase() + providerId.slice(1) : undefined);

    const profile = options.profile ?? this.envValue(
      "MADE_IN_ZINJIRA_CODEX_PROFILE",
      "SPECWEFT_CODEX_PROFILE",
      "MIZ_CODEX_PROFILE",
      "CODEX_PROFILE",
    );

    const apiKey = options.apiKey ?? this.envValue(
      "MADE_IN_ZINJIRA_CODEX_API_KEY",
      "SPECWEFT_CODEX_API_KEY",
      "MIZ_CODEX_API_KEY",
      "CODEX_API_KEY",
    );

    const configOverrides = {
      ...(options.config ?? {}),
      ...(options.configOverrides ?? {}),
      ...(options.overrides ?? {}),
      ...(providerConfig.config ?? {}),
      ...(providerConfig.configOverrides ?? {}),
      ...(providerConfig.overrides ?? {}),
    };
    const envConfig = this.parseJsonConfig(this.envValue(
      "MADE_IN_ZINJIRA_CODEX_CONFIG",
      "SPECWEFT_CODEX_CONFIG",
      "MIZ_CODEX_CONFIG",
      "CODEX_CONFIG",
    ));
    const envOverrides = this.parseJsonConfig(this.envValue(
      "MADE_IN_ZINJIRA_CODEX_CONFIG_OVERRIDES",
      "SPECWEFT_CODEX_CONFIG_OVERRIDES",
      "MIZ_CODEX_CONFIG_OVERRIDES",
      "CODEX_CONFIG_OVERRIDES",
    ));
    Object.assign(configOverrides, envConfig, envOverrides);

    this.model = model;
    this.providerId = providerId;
    this.providerName = providerName;
    this.baseUrl = baseUrl;
    this.envKey = envKey;
    this.wireApi = wireApi;
    this.profile = profile;
    this.apiKey = apiKey;
    this.configOverrides = configOverrides;
  }

  private envValue(...names: string[]): string | undefined {
    for (const name of names) {
      const value = process.env[name]?.trim();
      if (value) return value;
    }
    return undefined;
  }

  private parseJsonConfig(value: string | undefined): Record<string, string | number | boolean> {
    if (!value) return {};
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, string | number | boolean>;
      }
    } catch {
      // Treat a non-JSON value as a single raw key=value override.
      if (value.includes("=")) {
        const [key, ...rest] = value.split("=");
        if (key.trim()) return { [key.trim()]: rest.join("=").trim() };
      }
    }
    return {};
  }

  private buildCodexConfigArgs(includeProfile = true): string[] {
    const args: string[] = [];
    if (this.model) {
      args.push("-m", this.model);
    }
    if (this.providerId) {
      args.push("-c", `model_provider="${this.providerId}"`);
      if (this.providerName) {
        args.push("-c", `model_providers.${this.providerId}.name="${this.providerName}"`);
      }
      if (this.baseUrl) {
        args.push("-c", `model_providers.${this.providerId}.base_url="${this.baseUrl}"`);
      }
      if (this.envKey) {
        args.push("-c", `model_providers.${this.providerId}.env_key="${this.envKey}"`);
      }
      if (this.wireApi) {
        args.push("-c", `model_providers.${this.providerId}.wire_api="${this.wireApi}"`);
      }
    }
    if (includeProfile && this.profile) {
      args.push("-p", this.profile);
    }
    for (const [key, value] of Object.entries(this.configOverrides)) {
      args.push("-c", `${key}=${this.formatConfigValue(value)}`);
    }
    return args;
  }

  private formatConfigValue(value: string | number | boolean): string {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed;
      return `"${trimmed}"`;
    }
    return String(value);
  }

  private buildCodexEnvironment(
    taskId: string,
    sessionId: string,
    role: "planner" | "reviewer",
    environment?: readonly (readonly [string, string])[],
  ): Record<string, string> {
    const env: Record<string, string> = {
      ...process.env,
      ...Object.fromEntries(environment ?? []),
      MADE_IN_ZINJIRA_TASK_ID: taskId,
      MADE_IN_ZINJIRA_AGENT_SESSION_ID: sessionId,
      MADE_IN_ZINJIRA_AGENT_ROLE: role,
      SPECWEFT_TASK_ID: taskId,
      SPECWEFT_AGENT_SESSION_ID: sessionId,
      SPECWEFT_AGENT_ROLE: role,
    };
    if (this.apiKey) {
      const keyName = this.envKey || "OPENAI_API_KEY";
      env[keyName] = this.apiKey;
      if (keyName !== "OPENAI_API_KEY") env.OPENAI_API_KEY = this.apiKey;
    }
    return env;
  }

  async detect(): Promise<boolean> {
    try {
      execFileSync(this.executablePath, ["--version"], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 5000,
      });
      return true;
    } catch {
      return false;
    }
  }

  async version(): Promise<string | undefined> {
    try {
      const out = execFileSync(this.executablePath, ["--version"], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 5000,
        encoding: "utf-8",
      });
      return (out as unknown as string).trim();
    } catch {
      return undefined;
    }
  }

  async start(input: AgentStartInput): Promise<AgentResult> {
    const startTime = Date.now();

    // Codex's supported non-interactive interface is "codex exec".
    // Resume uses the explicit thread ID; all arguments remain shell-free.
    const resumeId = input.resumeFromSessionId ?? input.session.nativeSessionId;
    const resumeConfigArgs = this.buildCodexConfigArgs(false);
    const newRunConfigArgs = this.buildCodexConfigArgs(true);
    const args: string[] = resumeId
      ? ["exec", "resume", resumeId, input.taskBrief, "--json", ...resumeConfigArgs]
      : ["exec", "--json", "--cd", input.workingDirectory, ...newRunConfigArgs, input.taskBrief];

    const role = input.role ?? "planner";
    const proc = spawn(this.executablePath, args, {
      cwd: input.workingDirectory,
      env: this.buildCodexEnvironment(input.session.taskId, input.session.id, role, input.environment),
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));

    let settled = false;
    let exitCode: number | null = null;
    let terminationReason: AgentResult["terminationReason"] = "completed";

    const timeoutId = setTimeout(() => {
      if (!settled) {
        terminationReason = "timeout";
        proc.kill("SIGTERM");
      }
    }, input.timeoutMs);

    const finish = (code: number | null, reason: AgentResult["terminationReason"]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      exitCode = code;
      terminationReason = reason;
      this.running.delete(input.session.id);
    };

    proc.on("close", (code) => finish(code, "completed"));
    proc.on("error", (err) => {
      stderr += err.message;
      finish(-1, "crash");
    });

    this.running.set(input.session.id, { proc });

    // The task brief is supplied as a positional argument to "codex exec".
    proc.stdin?.end();

    return new Promise<AgentResult>((resolve) => {
      const check = () => {
        if (settled) {
          resolve({
            sessionId: input.session.id,
            nativeSessionId: extractCodexThreadId(stdout) ??
              input.resumeFromSessionId ?? input.session.nativeSessionId,
            exitCode,
            stdout,
            stderr,
            durationMs: Date.now() - startTime,
            terminated: terminationReason !== "completed",
            terminationReason,
          });
          return;
        }
        setTimeout(check, 100);
      };
      check();
    });
  }

  async cancel(sessionId: string): Promise<void> {
    const entry = this.running.get(sessionId);
    if (!entry) return;
    try {
      entry.proc.kill("SIGTERM");
    } catch {
      // process may already be gone
    }
    setTimeout(() => {
      try {
        entry.proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 5000);
    this.running.delete(sessionId);
  }

  async isRunning(sessionId: string): Promise<boolean> {
    const entry = this.running.get(sessionId);
    if (!entry) return false;
    return !entry.proc.killed;
  }

  async validateInterface(): Promise<{
    compatible: boolean;
    reason?: string;
  }> {
    const version = await this.version();
    if (!version) {
      return {
        compatible: false,
        reason: `Could not resolve Codex version at ${this.executablePath}`,
      };
    }
    try {
      const execHelp = execFileSync(this.executablePath, ["exec", "--help"], {
        stdio: ["ignore", "pipe", "pipe"], timeout: 5000, encoding: "utf-8",
      }) as unknown as string;
      const resumeHelp = execFileSync(this.executablePath, ["exec", "resume", "--help"], {
        stdio: ["ignore", "pipe", "pipe"], timeout: 5000, encoding: "utf-8",
      }) as unknown as string;
      if (!execHelp.includes("--json") || !execHelp.includes("--cd") ||
          !resumeHelp.includes("--json") || !resumeHelp.includes("SESSION_ID")) {
        return { compatible: false, reason: "Codex exec/resume is missing required JSON, cwd, or session flags" };
      }
      return { compatible: true, reason: `Codex CLI ${version}; exec/resume flags verified` };
    } catch {
      return { compatible: false, reason: "Could not verify Codex exec/resume flags" };
    }
  }
}
