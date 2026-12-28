export type RuntimeKind = "node" | "python" | "go" | "rust" | "dotnet" | "php" | "unknown";

export interface GitHubRepository {
  readonly id: string;
  readonly url: string;
  readonly owner: string;
  readonly name: string;
  readonly localPath: string;
  readonly pinnedRef: string;
  readonly fetchedCommit?: string;
  readonly checkedOutCommit?: string;
  readonly runtime: RuntimeKind;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RepositoryInspection {
  readonly id: string;
  readonly url: string;
  readonly owner: string;
  readonly name: string;
  readonly localPath: string;
  readonly existsLocally: boolean;
  readonly registered: boolean;
  readonly pinnedRef: string;
  readonly runtime: RuntimeKind;
  readonly suggestedCommands: readonly string[];
}

export interface GitCommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}
