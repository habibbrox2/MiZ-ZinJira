#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = join(root, "dist", "src", "mcp", "server.js");

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with code ${result.status}`);
  }
}

function hasCommand(command) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore", shell: false });
  return result.status === 0;
}

function installDependencies() {
  if (hasCommand("pnpm")) {
    run("pnpm", ["install"]);
    return;
  }
  run("corepack", ["pnpm", "install"]);
}

function buildProject() {
  if (hasCommand("pnpm")) {
    run("pnpm", ["run", "build"]);
    return;
  }
  run("corepack", ["pnpm", "run", "build"]);
}

function openCodeConfigPath() {
  return join(homedir(), ".config", "opencode", "opencode.json");
}

export function updateOpenCodeConfig({
  configPath = openCodeConfigPath(),
  projectRoot = root,
  serverPath = join(projectRoot, "dist", "src", "mcp", "server.js"),
} = {}) {
  mkdirSync(dirname(configPath), { recursive: true });

  let config = {};
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, "utf8");
    try {
      config = JSON.parse(raw);
    } catch (error) {
      throw new Error(`OpenCode config is not valid JSON: ${configPath}`);
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error(`OpenCode config must be a JSON object: ${configPath}`);
    }
  }

  if (!config.mcp || typeof config.mcp !== "object" || Array.isArray(config.mcp)) {
    config.mcp = {};
  }
  if (!config.mcp.servers || typeof config.mcp.servers !== "object" || Array.isArray(config.mcp.servers)) {
    config.mcp.servers = {};
  }

  // Merge only MIZ-specific fields. Preserve all other settings.
  config.mcp.servers.miz = {
    type: "local",
    command: ["node", serverPath],
    cwd: projectRoot,
    codemode: false,
  };

  if (config.default_agent !== "build") {
    config.default_agent = "build";
  }

  if (!existsSync(serverPath)) {
    throw new Error(`Built MCP server not found: ${serverPath}. Run the build first.`);
  }

  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return configPath;
}

function main() {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < 18) {
    throw new Error(`Node.js 18+ is required. Current: ${process.versions.node}`);
  }

  console.log("Installing dependencies...");
  installDependencies();

  console.log("Building MIZ...");
  buildProject();

  console.log("Updating OpenCode configuration...");
  const configPath = updateOpenCodeConfig();

  console.log("");
  console.log("MIZ setup complete.");
  console.log(`OpenCode config updated: ${configPath}`);
  console.log("MIZ MCP server: miz");
  console.log("Default OpenCode agent: build");
  console.log("");
  console.log("Next steps:");
  console.log("1. Restart OpenCode Desktop.");
  console.log("2. Run MIZ with: pnpm run dev");
}

const isMainModule =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
