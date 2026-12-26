import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";

describe("setup script OpenCode config", () => {
  it("merges the miz server and preserves unrelated settings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "miz-setup-"));
    const configPath = join(dir, "opencode.json");
    const projectRoot = join(dir, "project");
    const serverPath = join(projectRoot, "dist", "src", "mcp", "server.js");

    mkdirSync(projectRoot, { recursive: true });
    mkdirSync(join(projectRoot, "dist", "src", "mcp"), { recursive: true });
    writeFileSync(serverPath, "// server", "utf8");
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          unrelated: "keep-me",
          mcp: {
            servers: {
              other: { type: "local", command: ["node", "other.js"] },
            },
          },
        },
        null,
        2
      ),
      "utf8"
    );

    // @ts-ignore - setup.mjs has no TypeScript declarations
    const { updateOpenCodeConfig } = (await import("../../../scripts/setup.mjs")) as {
      updateOpenCodeConfig: (options?: {
        configPath?: string;
        projectRoot?: string;
        serverPath?: string;
      }) => string;
    };
    updateOpenCodeConfig({ configPath, projectRoot, serverPath });

    const result = JSON.parse(readFileSync(configPath, "utf8"));
    expect(result.unrelated).toBe("keep-me");
    expect(result.mcp.servers.other).toEqual({ type: "local", command: ["node", "other.js"] });
    expect(result.mcp.servers.miz).toEqual({
      type: "local",
      command: ["node", serverPath],
      cwd: projectRoot,
      codemode: false,
    });
    expect(result.default_agent).toBe("build");

    rmSync(dir, { recursive: true, force: true });
  });
});
