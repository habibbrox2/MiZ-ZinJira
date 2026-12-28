import fs from "node:fs";
import path from "node:path";
import type { RuntimeKind } from "./types.js";

export interface RuntimeDetection {
  readonly runtime: RuntimeKind;
  readonly manifests: readonly string[];
  readonly suggestedCommands: readonly string[];
}

function exists(root: string, name: string): boolean {
  try {
    return fs.statSync(path.join(root, name)).isFile();
  } catch {
    return false;
  }
}

/** Detects project metadata only. It never installs dependencies or executes repository code. */
export function detectRuntime(root: string): RuntimeDetection {
  const manifests: string[] = [];
  const commands: string[] = [];

  if (exists(root, "package.json")) {
    manifests.push("package.json");
    commands.push("npm install");
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: Record<string, unknown> };
      if (typeof manifest.scripts?.build === "string") commands.push("npm run build");
      if (typeof manifest.scripts?.test === "string") commands.push("npm test");
    } catch {
      // A malformed manifest is reported as Node.js metadata, but no scripts are suggested.
    }
    return { runtime: "node", manifests, suggestedCommands: commands };
  }
  if (exists(root, "pyproject.toml") || exists(root, "requirements.txt")) {
    if (exists(root, "pyproject.toml")) {
      manifests.push("pyproject.toml");
      commands.push("python -m pip install -e .");
    }
    if (exists(root, "requirements.txt")) {
      manifests.push("requirements.txt");
      commands.push("python -m pip install -r requirements.txt");
    }
    return { runtime: "python", manifests, suggestedCommands: commands };
  }
  if (exists(root, "go.mod")) {
    manifests.push("go.mod");
    commands.push("go mod download", "go build ./...");
    return { runtime: "go", manifests, suggestedCommands: commands };
  }
  if (exists(root, "Cargo.toml")) {
    manifests.push("Cargo.toml");
    commands.push("cargo fetch", "cargo build");
    return { runtime: "rust", manifests, suggestedCommands: commands };
  }
  if (exists(root, "composer.json")) {
    manifests.push("composer.json");
    commands.push("composer install");
    return { runtime: "php", manifests, suggestedCommands: commands };
  }
  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    const projectFile = entries.find((entry) => entry.isFile() && entry.name.endsWith(".csproj"));
    if (projectFile) {
      manifests.push(projectFile.name);
      commands.push("dotnet restore", "dotnet build");
      return { runtime: "dotnet", manifests, suggestedCommands: commands };
    }
  } catch {
    // A missing/unreadable directory is treated as an unknown runtime.
  }
  return { runtime: "unknown", manifests, suggestedCommands: [] };
}
