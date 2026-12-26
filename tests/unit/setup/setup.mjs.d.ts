declare module "../../../scripts/setup.mjs" {
  export function updateOpenCodeConfig(options?: {
    configPath?: string;
    projectRoot?: string;
    serverPath?: string;
  }): string;
}
