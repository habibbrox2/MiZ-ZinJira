/**
 * MIZ Argument Validator - Schema-Based Validation
 *
 * Validates arguments against normalized tool schemas from the tool registry.
 * Provides validation results with error details, risk scoring, and approval status.
 *
 * Design notes:
 - Validation uses registered tool schemas from the ToolRegistry.
 - Required fields are checked for presence.
 - Property types are validated against schema definitions.
 - Risk scoring is based on validation errors (80 if errors, 20 if valid).
 - Approval status is derived from validation validity.
*/

import type { ApprovalClass, ValidationResult } from "./tool-registry.js";
import { ToolRegistry } from "./tool-registry.js";

/** Argument validator interface. */
export interface ArgumentValidator {
  /** Validate arguments against a tool's normalized schema. */
  validate(tool: ApprovalClass, args: any): Promise<ValidationResult>;
}

/** Argument validator implementation. */
export class ArgumentValidatorImpl implements ArgumentValidator {
  private toolRegistry: ToolRegistry;

  constructor(toolRegistry: ToolRegistry) {
    this.toolRegistry = toolRegistry;
  }

  /** Validate arguments against the tool's normalized schema. */
  async validate(tool: ApprovalClass, args: any): Promise<ValidationResult> {
    // 1. Get normalized schema for tool
    const schema = this.toolRegistry.getSchema(tool);
    if (!schema) {
      return {
        valid: false,
        errors: [{ field: "tool", reason: "Unknown tool" }],
        riskScore: 100,
        approved: false,
      };
    }

    // 2. Validate required fields
    const errors: Array<{ field: string; reason: string }> = [];
    const requiredFields = schema.required || [];

    for (const req of requiredFields) {
      if (!(req in args)) {
        errors.push({ field: req, reason: `Required field ${req} missing` });
      }
    }

    // 3. Validate property types
    const properties = schema.parameters.properties || {};
    for (const [key, prop] of Object.entries(properties)) {
      if (key in args) {
        const value = args[key];
        if (prop.type && !(prop.type === "array" ? Array.isArray(value) : prop.type === "null" ? value === null : typeof value === prop.type)) {
          errors.push({ field: `${key}.type`, reason: `Expected ${prop.type}, got ${typeof value}` });
        }
      }
    }

    // 4. Risk scoring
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

/** Create an argument validator instance. */
export function createArgumentValidator(toolRegistry: ToolRegistry): ArgumentValidator {
  return new ArgumentValidatorImpl(toolRegistry);
}

export default ArgumentValidatorImpl;
