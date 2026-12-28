import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { withCrossProcessFileLock } from "../core/cross-process-lock.js";
import { parseGitHubRepositoryUrl, resolveRepositoryPath, validateGitRef } from "./repository-url.js";
import { detectRuntime } from "./runtime-detector.js";
import type { GitCommandResult, GitHubRepository, RepositoryInspection } from "./types.js";

export interface RepositoryManagerOptions {
  readonly projectRoot?: string;
  readonly storageRoot?: string;
  readonly gitExecutable?: string;
  readonly commandTimeoutMs?: number;
  readonly maxOutputBytes?: number;
}

export type ApprovalGate = (summary: string) => Promise<boolean>;

function isRecord(value: unknown): value is GitHubRepository {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<GitHubRepository>;
  return typeof record.id === "string" &&
    typeof record.url === "string" &&
    typeof record.owner === "string" &&
    typeof record.name === "string" &&
    typeof record.localPath === "string" &&
    typeof record.pinnedRef === "string" &&
    ["node", "python", "go", "rust", "dotnet", "php", "unknown"].includes(String(record.runtime)) &&
    typeof record.createdAt === "string" &&
    typeof record.updatedAt === "string";
}

function writeAtomic(filePath: string, content: string): void {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });
  const tempPath = path.join(directory, `.tmp-${process.pid}-${crypto.randomUUID()}`);
  fs.writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx" });
  fs.renameSync(tempPath, filePath);
}

export class HybridMcpRepositoryManager {
  readonly storageRoot: string;
  readonly repositoriesRoot: string;
  private readonly registryPath: string;
  private readonly hooksPath: string;
  private readonly gitExecutable: string;
  private readonly commandTimeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(options: RepositoryManagerOptions = {}) {
    const projectRoot = path.resolve(options.projectRoot ?? process.env.MIZ_PROJECT_ROOT ?? process.cwd());
    this.storageRoot = path.resolve(options.storageRoot ?? path.join(projectRoot, "runtime", "hybrid-mcp-manager"));
    this.repositoriesRoot = path.join(this.storageRoot, "repositories");
    this.registryPath = path.join(this.storageRoot, "repositories.json");
    this.hooksPath = path.join(this.storageRoot, "disabled-hooks");
    this.gitExecutable = options.gitExecutable ?? "git";
    this.commandTimeoutMs = options.commandTimeoutMs ?? 120_000;
    this.maxOutputBytes = options.maxOutputBytes ?? 128 * 1024;
  }

  async listRepositories(): Promise<GitHubRepository[]> {
    return this.readRegistrySync();
  }

  private readRegistrySync(): GitHubRepository[] {
    this.assertNoReparsePath(this.registryPath);
    if (!fs.existsSync(this.registryPath)) return [];
    const registryStat = fs.lstatSync(this.registryPath);
    if (!registryStat.isFile() || registryStat.isSymbolicLink() || registryStat.nlink > 1) {
      throw new Error("Repository registry must be a regular, non-linked file");
    }
    const raw: unknown = JSON.parse(fs.readFileSync(this.registryPath, "utf8"));
    if (!Array.isArray(raw) || !raw.every(isRecord)) {
      throw new Error("Repository registry is malformed; refusing to overwrite it");
    }
    const records = raw.map((entry) => ({ ...entry }));
    const seen = new Set<string>();
    for (const record of records) {
      const parsed = parseGitHubRepositoryUrl(record.url);
      if (parsed.id !== record.id || parsed.owner !== record.owner || parsed.name !== record.name) {
        throw new Error("Repository registry identity does not match its canonical GitHub URL");
      }
      validateGitRef(record.pinnedRef);
      const expectedPath = resolveRepositoryPath(this.repositoriesRoot, parsed.owner, parsed.name);
      if (path.resolve(record.localPath).toLowerCase() !== expectedPath.toLowerCase()) {
        throw new Error("Repository registry contains a path outside its managed identity");
      }
      if (seen.has(record.id)) throw new Error("Repository registry contains duplicate identifiers");
      seen.add(record.id);
      this.assertNoReparsePath(expectedPath);
    }
    return records;
  }

  async inspectRepository(url: string): Promise<RepositoryInspection> {
    const parsed = parseGitHubRepositoryUrl(url);
    const localPath = resolveRepositoryPath(this.repositoriesRoot, parsed.owner, parsed.name);
    this.assertNoReparsePath(localPath);
    const registered = (await this.listRepositories()).find((entry) => entry.id === parsed.id);
    const existsLocally = this.isSafeDirectory(localPath);
    const runtime = existsLocally ? detectRuntime(localPath) : { runtime: "unknown" as const, suggestedCommands: [] as string[] };
    return {
      id: parsed.id,
      url: parsed.url,
      owner: parsed.owner,
      name: parsed.name,
      localPath,
      existsLocally,
      registered: Boolean(registered),
      pinnedRef: registered?.pinnedRef ?? "main",
      runtime: runtime.runtime,
      suggestedCommands: runtime.suggestedCommands,
    };
  }

  async cloneRepository(url: string, gate: ApprovalGate, pinnedRef = "main"): Promise<GitHubRepository> {
    const parsed = parseGitHubRepositoryUrl(url);
    const ref = validateGitRef(pinnedRef);
    const target = resolveRepositoryPath(this.repositoriesRoot, parsed.owner, parsed.name);
    this.assertNoReparsePath(this.storageRoot);
    if (this.pathEntryExists(target)) throw new Error("Target already exists; inspect it before attempting another clone");
    if (!(await gate(`Clone ${parsed.url} into ${target} without checkout or submodules`))) {
      throw new Error("Clone denied: explicit approval was not granted");
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    const stagingPath = path.join(path.dirname(target), ".miz-clone-" + crypto.randomUUID());
    this.assertNoReparsePath(stagingPath);
    try {
      await this.runGit(
        ["clone", "--no-checkout", "--no-recurse-submodules", "--filter=blob:none", "--", parsed.url, stagingPath],
        path.dirname(target),
      );
      const remote = await this.runGit(["remote", "get-url", "origin"], stagingPath);
      if (remote.stdout.trim().replace(/\.git$/i, "").toLowerCase() !== parsed.url.replace(/\.git$/i, "").toLowerCase()) {
        throw new Error("Cloned repository origin did not match the validated GitHub URL");
      }
      this.assertNoReparsePath(stagingPath);
      fs.renameSync(stagingPath, target);
      const now = new Date().toISOString();
      const record: GitHubRepository = {
        ...parsed,
        localPath: target,
        pinnedRef: ref,
        runtime: "unknown",
        createdAt: now,
        updatedAt: now,
      };
      try {
        await this.upsertRecord(record);
      } catch (error) {
        // The target was created by this operation; move it back to the unique
        // staging name before cleanup so a registry failure cannot leave an
        // apparently managed but unregistered checkout behind.
        fs.renameSync(target, stagingPath);
        throw error;
      }
      return record;
    } catch (error) {
      if (this.pathEntryExists(stagingPath)) {
        this.assertNoReparsePath(stagingPath);
        fs.rmSync(stagingPath, { recursive: true, force: false });
      }
      throw error;
    }
  }

  /** Fetches remote objects only. It never checks out files or runs repository code. */
  async fetchRepository(id: string, ref: string, gate: ApprovalGate): Promise<GitHubRepository> {
    const safeRef = validateGitRef(ref);
    const record = await this.getRegisteredRepository(id);
    await this.assertRepositoryIdentity(record);
    if (!(await gate(`Fetch ${safeRef} from ${record.url} into ${record.localPath}`))) {
      throw new Error("Fetch denied: explicit approval was not granted");
    }
    await this.runGit(["fetch", "--no-tags", "--", "origin", safeRef], record.localPath);
    const commit = (await this.runGit(["rev-parse", "FETCH_HEAD"], record.localPath)).stdout.trim();
    const updated: GitHubRepository = {
      ...record,
      pinnedRef: safeRef,
      fetchedCommit: commit,
      updatedAt: new Date().toISOString(),
    };
    await this.upsertRecord(updated);
    return updated;
  }

  /** Checks out an already-fetched, explicit ref after a separate approval. */
  async checkoutRepository(id: string, ref: string, gate: ApprovalGate): Promise<GitHubRepository> {
    const safeRef = validateGitRef(ref);
    const record = await this.getRegisteredRepository(id);
    await this.assertRepositoryIdentity(record);
    if (!(await gate(`Checkout ${safeRef} in ${record.localPath} (detached HEAD)`))) {
      throw new Error("Checkout denied: explicit approval was not granted");
    }
    const status = (await this.runGit(["status", "--porcelain", "--untracked-files=all"], record.localPath)).stdout;
    if (status.trim()) throw new Error("Checkout refused: repository has uncommitted or untracked files");
    const previousHead = (await this.runGit(["rev-parse", "--verify", "HEAD^{commit}"], record.localPath)).stdout.trim();
    const targetCommit = (await this.runGit(["rev-parse", "--verify", "--end-of-options", safeRef + "^{commit}"], record.localPath)).stdout.trim();
    if (!/^[a-f0-9]{40,64}$/i.test(previousHead) || !/^[a-f0-9]{40,64}$/i.test(targetCommit)) {
      throw new Error("Checkout refused: Git did not resolve both commits to full object IDs");
    }
    try {
      await this.runGit(["checkout", "--detach", targetCommit], record.localPath);
      const commit = (await this.runGit(["rev-parse", "--verify", "HEAD^{commit}"], record.localPath)).stdout.trim();
      if (commit.toLowerCase() !== targetCommit.toLowerCase()) throw new Error("Checked-out commit did not match the approved target");
      const postStatus = (await this.runGit(["status", "--porcelain", "--untracked-files=all"], record.localPath)).stdout;
      if (postStatus.trim()) throw new Error("Checkout integrity check found unexpected working-tree changes");
      const runtime = detectRuntime(record.localPath);
      const updated: GitHubRepository = {
        ...record,
        pinnedRef: safeRef,
        checkedOutCommit: commit,
        runtime: runtime.runtime,
        updatedAt: new Date().toISOString(),
      };
      await this.upsertRecord(updated);
      return updated;
    } catch (error) {
      try {
        await this.runGit(["checkout", "--detach", previousHead], record.localPath);
        const restored = (await this.runGit(["rev-parse", "--verify", "HEAD^{commit}"], record.localPath)).stdout.trim();
        if (restored.toLowerCase() !== previousHead.toLowerCase()) {
          throw new Error("Rollback HEAD mismatch: expected " + previousHead + ", got " + restored);
        }
      } catch (rollbackError) {
        throw new Error("Checkout failed and automatic rollback could not be verified: " +
          (rollbackError instanceof Error ? rollbackError.message : String(rollbackError)));
      }
      throw error;
    }
  }

  private async getRegisteredRepository(id: string): Promise<GitHubRepository> {
    if (typeof id !== "string" || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/.test(id)) {
      throw new Error("Invalid repository identifier");
    }
    const record = (await this.listRepositories()).find((entry) => entry.id === id.toLowerCase());
    if (!record) throw new Error(`Repository is not registered: ${id}`);
    return record;
  }

  private async assertRepositoryIdentity(record: GitHubRepository): Promise<void> {
    const parsed = parseGitHubRepositoryUrl(record.url);
    if (parsed.id !== record.id) throw new Error("Repository registry identity mismatch");
    const expectedPath = resolveRepositoryPath(this.repositoriesRoot, parsed.owner, parsed.name);
    this.assertNoReparsePath(expectedPath);
    if (path.resolve(record.localPath).toLowerCase() !== expectedPath.toLowerCase()) {
      throw new Error("Repository path does not match its managed identity");
    }
    if (!this.isSafeDirectory(expectedPath)) throw new Error("Managed repository directory is missing or is a reparse point");
    const stat = fs.lstatSync(expectedPath);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Managed repository path is not a regular directory");
    const gitRoot = (await this.runGit(["rev-parse", "--show-toplevel"], expectedPath)).stdout.trim();
    if (path.resolve(gitRoot).toLowerCase() !== expectedPath.toLowerCase()) {
      throw new Error("Managed path is not the expected Git working tree");
    }
    const remote = (await this.runGit(["remote", "get-url", "origin"], expectedPath)).stdout.trim();
    if (remote.replace(/\.git$/i, "").toLowerCase() !== parsed.url.replace(/\.git$/i, "").toLowerCase()) {
      throw new Error("Managed repository origin no longer matches its validated GitHub URL");
    }
  }

  private pathEntryExists(target: string): boolean {
    try {
      fs.lstatSync(target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  private assertNoReparsePath(target: string): void {
    const resolved = path.resolve(target);
    const parsed = path.parse(resolved);
    let current = parsed.root;
    for (const segment of path.relative(parsed.root, resolved).split(path.sep).filter(Boolean)) {
      current = path.join(current, segment);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      if (stat.isSymbolicLink()) throw new Error(`Reparse point rejected in managed path: ${current}`);
    }
  }

  private isSafeDirectory(target: string): boolean {
    try {
      const stat = fs.lstatSync(target);
      return stat.isDirectory() && !stat.isSymbolicLink();
    } catch {
      return false;
    }
  }

  private async upsertRecord(record: GitHubRepository): Promise<void> {
    this.assertNoReparsePath(this.storageRoot);
    const lockPath = path.join(this.storageRoot, "repositories.lock");
    this.assertNoReparsePath(lockPath);
    withCrossProcessFileLock(lockPath, () => {
      const current = this.readRegistrySync();
      const next = current.filter((entry) => entry.id !== record.id);
      next.push(record);
      next.sort((a, b) => a.id.localeCompare(b.id));
      writeAtomic(this.registryPath, JSON.stringify(next, null, 2) + "\n");
    });
  }

  private runGit(args: readonly string[], cwd: string): Promise<GitCommandResult> {
    const started = Date.now();
    return new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      let timedOut = false;
      this.assertNoReparsePath(this.storageRoot);
      fs.mkdirSync(this.hooksPath, { recursive: true });
      this.assertNoReparsePath(this.hooksPath);
      if (fs.readdirSync(this.hooksPath).length > 0) {
        reject(new Error("The manager hook-disable directory must remain empty"));
        return;
      }
      const hardenedArgs = [
        "-c", "credential.helper=",
        "-c", `core.hooksPath=${this.hooksPath}`,
        "-c", "protocol.file.allow=never",
        ...args,
      ];
      const child = spawn(this.gitExecutable, hardenedArgs, {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
          GCM_INTERACTIVE: "Never",
        },
      });
      const append = (current: string, chunk: Buffer): string => {
        const remaining = Math.max(0, this.maxOutputBytes - Buffer.byteLength(current, "utf8"));
        return current + chunk.subarray(0, remaining).toString("utf8");
      };
      child.stdout.on("data", (chunk: Buffer) => { stdout = append(stdout, chunk); });
      child.stderr.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk); });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, this.commandTimeoutMs);
      const finish = (code: number | null, error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          reject(error);
          return;
        }
        if (code !== 0 || timedOut) {
          reject(new Error(timedOut
            ? `Git command timed out after ${this.commandTimeoutMs}ms`
            : `Git command failed (exit ${String(code)}): ${stderr.slice(0, 2000)}`));
          return;
        }
        resolve({ exitCode: code, stdout, stderr, durationMs: Date.now() - started });
      };
      child.once("error", (error) => finish(null, error));
      child.once("close", (code) => finish(code));
    });
  }
}
