/**
 * MIZ Tool Registry with Schema Normalization
 *
 * Registers and validates tool schemas for all ApprovalClass values.
 * Provides normalized schemas, argument validation, and MCP integration.
 *
 * Design notes:
 - Tool schemas define parameter types, required fields, side effects, and risk levels.
 - Schema normalization ensures consistent format across all providers.
 - Argument validation uses registered schemas with risk scoring.
 - MCP integration methods enable filesystem, terminal, and browser operations.
*/



/** Canonical tool names (ApprovalClass values). */
export enum ApprovalClass {
  miz_read_file = "miz.read_file",
  miz_write_file = "miz.write_file",
  miz_terminal_execute = "miz.terminal_execute",
  miz_terminal_background = "miz.terminal_background",
  miz_search_files = "miz.search_files",
  miz_git_status = "miz.git_status",
  miz_git_commit = "miz.git_commit",
  miz_git_push = "miz.git_push",
}

/** Normalized property type. */
export type NormalizedPropertyType =
  | "string"
  | "number"
  | "boolean"
  | "array"
  | "null";

/** Normalized property definition. */
export interface NormalizedProperty {
  type: NormalizedPropertyType;
  description: string;
  items?: { type: NormalizedPropertyType };
}

/** Normalized tool schema. */
export interface NormalizedToolSchema {
  tool: ApprovalClass;
  version?: string;
  parameters: {
    type: "object";
    properties: Record<string, NormalizedProperty>;
  };
  required?: string[];
  side_effects:
    | "read"
    | "write"
    | "execute"
    | "network"
    | "none";
  risk_level: "low" | "medium" | "high";
}

/** Validation result from argument validation. */
export interface ValidationResult {
  valid: boolean;
  errors: Array<{ field: string; reason: string }>;
  riskScore: number; // 0-100
  approved: boolean;
}

/** Tool registry interface. */
export interface ToolRegistry {
  /** Register a tool with its normalized schema. */
  register(tool: ApprovalClass, schema: NormalizedToolSchema): void;
  /** Get the normalized schema for a tool. */
  getSchema(tool: ApprovalClass): NormalizedToolSchema | null;
  /** Get all registered tools with their schemas. */
  getAllTools(): Array<{ tool: ApprovalClass; schema: NormalizedToolSchema }>;
  /** Normalize a raw schema to the canonical format. */
  normalize(schema: any): NormalizedToolSchema;
  /** Validate arguments against a tool's schema. */
  validateArgs(tool: ApprovalClass, args: any): ValidationResult;
}

/** Default tool schemas for all ApprovalClass values. */
export const defaultToolSchemas: NormalizedToolSchema[] = [
  {
    tool: ApprovalClass.miz_read_file,
    version: "1.0",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "File path to read",
        },
      },
    },
    required: ["target"],
    side_effects: "read",
    risk_level: "low",
  },
  {
    tool: ApprovalClass.miz_write_file,
    version: "1.0",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "File path to write",
        },
        candidateContent: {
          type: "string",
          description: "Content to write to the file",
        },
        purpose: {
          type: "string",
          description: "Purpose of the write operation",
        },
        riskSummary: {
          type: "string",
          description: "Summary of risks involved",
        },
      },
    },
    required: ["target", "candidateContent", "purpose", "riskSummary"],
    side_effects: "write",
    risk_level: "medium",
  },
  {
    tool: ApprovalClass.miz_terminal_execute,
    version: "1.0",
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "Terminal command to execute",
        },
        args: {
          type: "array",
          items: { type: "string" },
          description: "Arguments for the command",
        },
        workingDirectory: {
          type: "string",
          description: "Working directory for command execution",
        },
        timeoutMs: {
          type: "number",
          description: "Timeout in milliseconds",
        },
      },
    },
    required: ["command"],
    side_effects: "execute",
    risk_level: "high",
  },
  {
    tool: ApprovalClass.miz_terminal_background,
    version: "1.0",
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "Terminal command to execute background",
        },
        args: {
          type: "array",
          items: { type: "string" },
          description: "Arguments for the background command",
        },
        workingDirectory: {
          type: "string",
          description: "Working directory for background command",
        },
        timeoutMs: {
          type: "number",
          description: "Timeout in milliseconds",
        },
      },
    },
    required: ["command"],
    side_effects: "execute",
    risk_level: "high",
  },
  {
    tool: ApprovalClass.miz_search_files,
    version: "1.0",
    parameters: {
      type: "object",
      properties: {
        pattern: {
          type: "string",
          description: "Search pattern or regex",
        },
        path: {
          type: "string",
          description: "Directory path to search in",
        },
        include: {
          type: "string",
          description: "File extension filter (e.g. '.ts')",
        },
      },
    },
    required: ["pattern"],
    side_effects: "read",
    risk_level: "low",
  },
  {
    tool: ApprovalClass.miz_git_status,
    version: "1.0",
    parameters: {
      type: "object",
      properties: {},
    },
    side_effects: "none",
    risk_level: "low",
  },
  {
    tool: ApprovalClass.miz_git_commit,
    version: "1.0",
    parameters: {
      type: "object",
      properties: {
        message: {
          type: "string",
          description: "Commit message",
        },
        files: {
          type: "array",
          items: { type: "string" },
          description: "Files to include in commit",
        },
      },
    },
    required: ["message"],
    side_effects: "none",
    risk_level: "high",
  },
  {
    tool: ApprovalClass.miz_git_push,
    version: "1.0",
    parameters: {
      type: "object",
      properties: {},
    },
    side_effects: "none",
    risk_level: "high",
  },
];

/** ToolRegistry implementation. */
export class ToolRegistry implements ToolRegistry {
  private schemas: Map<ApprovalClass, NormalizedToolSchema> = new Map();

  constructor() {
    // Register default schemas
    for (const schema of defaultToolSchemas) {
      this.register(schema.tool, schema);
    }
  }

  register(tool: ApprovalClass, schema: NormalizedToolSchema): void {
    this.schemas.set(tool, schema);
  }

  getSchema(tool: ApprovalClass): NormalizedToolSchema | null {
    return this.schemas.get(tool) ?? null;
  }

  getAllTools(): Array<{ tool: ApprovalClass; schema: NormalizedToolSchema }> {
    return Array.from(this.schemas.entries()).map(([tool, schema]) => ({
      tool,
      schema,
    }));
  }

  normalize(schema: any): NormalizedToolSchema {
    // Default normalization - can be overridden by provider-specific logic
    return {
      tool: schema.tool || ApprovalClass.miz_read_file,
      version: schema.version,
      parameters: {
        type: "object",
        properties: schema.properties || {},
      },
      required: schema.required,
      side_effects: schema.side_effects ?? "none",
      risk_level: schema.risk_level ?? "low",
    };
  }

  validateArgs(tool: ApprovalClass, args: any): ValidationResult {
    const schema = this.getSchema(tool);
    if (!schema) {
      return {
        valid: false,
        errors: [{ field: "tool", reason: `Unknown tool: ${tool}` }],
        riskScore: 100,
        approved: false,
      };
    }

    const errors: Array<{ field: string; reason: string }> = [];

    // Validate required fields
    if (schema.required) {
      for (const req of schema.required) {
        if (!(req in args)) {
          errors.push({ field: req, reason: `Required field ${req} missing` });
        }
      }
    }

    // Validate property types
    const properties = schema.parameters.properties || {};
    for (const [key, prop] of Object.entries(properties)) {
      if (key in args) {
        const value = args[key];
        if (prop.type && !(prop.type === "array" ? Array.isArray(value) : prop.type === "null" ? value === null : typeof value === prop.type)) {
          errors.push({
            field: `${key}.type`,
            reason: `Expected ${prop.type}, got ${typeof value}`,
          });
        }
      }
    }

    // Risk scoring
    const riskScore = errors.length > 0 ? 80 : 20;
    const approved = errors.length === 0;

    return {
      valid: approved,
      errors,
      riskScore,
      approved,
    };
  }
}

export default ToolRegistry;
