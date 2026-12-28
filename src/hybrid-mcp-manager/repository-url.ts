import path from "node:path";

export interface ParsedGitHubRepository {
  readonly id: string;
  readonly url: string;
  readonly owner: string;
  readonly name: string;
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;

export function parseGitHubRepositoryUrl(input: string): ParsedGitHubRepository {
  if (typeof input !== "string" || input.length > 2048) {
    throw new Error("GitHub repository URL must be a string no longer than 2048 characters");
  }

  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    throw new Error("Invalid GitHub repository URL");
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== "github.com" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error("Only credential-free HTTPS URLs on github.com are supported");
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length !== 2) {
    throw new Error("GitHub URL must identify exactly one owner and repository");
  }

  const owner = segments[0];
  const rawName = segments[1].replace(/\.git$/i, "");
  if (!OWNER_RE.test(owner) || !REPO_RE.test(rawName) || rawName === "." || rawName === "..") {
    throw new Error("GitHub owner or repository name contains unsupported characters");
  }

  const name = rawName.replace(/\.git$/i, "");
  const id = `${owner.toLowerCase()}/${name.toLowerCase()}`;
  return {
    id,
    owner,
    name,
    url: `https://github.com/${owner}/${name}.git`,
  };
}

export function resolveRepositoryPath(root: string, owner: string, name: string): string {
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, owner, name);
  const relative = path.relative(resolvedRoot, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Repository target escaped the managed repository root");
  }
  return target;
}

export function validateGitRef(ref: string): string {
  if (
    typeof ref !== "string" ||
    ref.length < 1 ||
    ref.length > 128 ||
    ref.startsWith("-") ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    ref.includes("..") ||
    ref.includes("//") ||
    ref.includes("@{") ||
    /[\u0000-\u0020\\~^:?*\[]/.test(ref)
  ) {
    throw new Error("Invalid branch, tag, or commit reference");
  }
  return ref;
}
