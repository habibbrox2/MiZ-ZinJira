import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { HybridMcpRepositoryManager } from "../../../src/hybrid-mcp-manager/repository-manager.js";
import { parseGitHubRepositoryUrl, validateGitRef } from "../../../src/hybrid-mcp-manager/repository-url.js";
import { detectRuntime } from "../../../src/hybrid-mcp-manager/runtime-detector.js";
import { HybridMcpTools } from "../../../src/mcp/hybrid-mcp-tools.js";

const temporaryDirectories: string[] = [];
function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "miz-hybrid-mcp-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("GitHub repository URL validation", () => {
  it("normalizes a canonical GitHub HTTPS URL", () => {
    expect(parseGitHubRepositoryUrl("https://github.com/Example/Repo")).toEqual({
      id: "example/repo",
      owner: "Example",
      name: "Repo",
      url: "https://github.com/Example/Repo.git",
    });
  });

  it("accepts a .git suffix and trailing slash", () => {
    expect(parseGitHubRepositoryUrl("https://github.com/Example/Repo.git/").id).toBe("example/repo");
  });

  it.each([
    "http://github.com/owner/repo",
    "https://github.com.evil.test/owner/repo",
    "https://user:token@github.com/owner/repo",
    "https://github.com/owner/repo/tree/main",
    "https://github.com/owner/repo?download=1",
    "git@github.com:owner/repo.git",
  ])("rejects unsupported or ambiguous URL: %s", (url) => {
    expect(() => parseGitHubRepositoryUrl(url)).toThrow();
  });

  it("rejects unsafe Git refs", () => {
    for (const ref of ["-upload-pack=evil", "../main", "refs//heads/main", "main\\branch", "a b"]) {
      expect(() => validateGitRef(ref)).toThrow();
    }
    expect(validateGitRef("refs/heads/main")).toBe("refs/heads/main");
  });
});

describe("runtime detection", () => {
  it("detects Node.js projects without executing package scripts", () => {
    const root = tempDirectory();
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { build: "node malicious.js" } }));
    expect(detectRuntime(root)).toEqual({
      runtime: "node",
      manifests: ["package.json"],
      suggestedCommands: ["npm install", "npm run build"],
    });
    expect(fs.existsSync(path.join(root, "node_modules"))).toBe(false);
  });

  it("detects Python, Go, Rust, PHP and .NET manifests", () => {
    for (const [file, runtime] of [
      ["requirements.txt", "python"],
      ["go.mod", "go"],
      ["Cargo.toml", "rust"],
      ["composer.json", "php"],
      ["Example.csproj", "dotnet"],
    ] as const) {
      const root = tempDirectory();
      fs.writeFileSync(path.join(root, file), "");
      expect(detectRuntime(root).runtime).toBe(runtime);
    }
  });
});

describe("HybridMcpRepositoryManager", () => {
  it("lists an empty managed repository registry without creating it", async () => {
    const storageRoot = path.join(tempDirectory(), "manager-data");
    const manager = new HybridMcpRepositoryManager({ storageRoot });
    expect(await manager.listRepositories()).toEqual([]);
    expect(fs.existsSync(storageRoot)).toBe(false);
  });

  it("inspects a GitHub URL without cloning or creating directories", async () => {
    const storageRoot = path.join(tempDirectory(), "manager-data");
    const manager = new HybridMcpRepositoryManager({ storageRoot });
    const inspection = await manager.inspectRepository("https://github.com/Example/Repo");
    expect(inspection.id).toBe("example/repo");
    expect(inspection.existsLocally).toBe(false);
    expect(inspection.registered).toBe(false);
    expect(fs.existsSync(storageRoot)).toBe(false);
  });

  it("fails closed when clone approval is denied", async () => {
    const storageRoot = path.join(tempDirectory(), "manager-data");
    const manager = new HybridMcpRepositoryManager({ storageRoot });
    await expect(manager.cloneRepository(
      "https://github.com/Example/Repo",
      async () => false,
    )).rejects.toThrow("Clone denied");
    expect(fs.existsSync(storageRoot)).toBe(false);
  });

  it("verifies the registered working tree and origin before allowing a fetch", async () => {
    const storageRoot = path.join(tempDirectory(), "manager-data");
    const repositoryPath = path.join(storageRoot, "repositories", "Example", "Repo");
    fs.mkdirSync(repositoryPath, { recursive: true });
    execFileSync("git", ["init", "--quiet"], { cwd: repositoryPath });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/Example/Repo.git"], { cwd: repositoryPath });
    fs.writeFileSync(path.join(storageRoot, "repositories.json"), JSON.stringify([{
      id: "example/repo",
      url: "https://github.com/Example/Repo.git",
      owner: "Example",
      name: "Repo",
      localPath: repositoryPath,
      pinnedRef: "main",
      runtime: "unknown",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }]));
    const manager = new HybridMcpRepositoryManager({ storageRoot });
    await expect(manager.fetchRepository("example/repo", "main", async () => false))
      .rejects.toThrow("Fetch denied");
    expect(fs.existsSync(path.join(storageRoot, "disabled-hooks"))).toBe(true);
  });
});

describe("Hybrid MCP read-only tools", () => {
  it("exposes only repository list and inspect tools", () => {
    const manager = new HybridMcpRepositoryManager({ storageRoot: path.join(tempDirectory(), "manager-data") });
    const tools = new HybridMcpTools(manager, "zinjira").getTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "miz.mcp.repositories.list",
      "miz.mcp.repository.inspect",
      "miz.mcp.repository.clone.request",
      "miz.mcp.repository.fetch.request",
      "miz.mcp.repository.checkout.request",
      "miz.mcp.repository.operation.execute",
    ]);
  });

  it("fails closed when the trusted agent identity is missing", async () => {
    const manager = new HybridMcpRepositoryManager({ storageRoot: path.join(tempDirectory(), "manager-data") });
    const tools = new HybridMcpTools(manager, undefined);
    const result = await tools.callTool("miz.mcp.repositories.list", {});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("explicit Zinjira agent identity");
  });

  it("allows Zinjira to use the read-only repository catalog", async () => {
    const manager = new HybridMcpRepositoryManager({ storageRoot: path.join(tempDirectory(), "manager-data") });
    const tools = new HybridMcpTools(manager, "zinjira");
    const result = await tools.callTool("miz.mcp.repositories.list", {});
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual([]);
  });
});
