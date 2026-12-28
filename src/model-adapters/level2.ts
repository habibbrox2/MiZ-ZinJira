/**
 * MIZ Model Adapter Level 2: Structured Output (JSON Mode)
 *
 * Enables JSON-mode communication with models that support structured output.
 * Handles CRUD operations and validates parsed output against JSON Schema.
 *
 * Design notes:
 - Level 2 adapters generate prompts optimized for JSON-mode responses.
 - Parsing includes fallbacks for malformed JSON or missing fields.
 - Output validation uses JSON Schema validation.
 - CRUD result handling provides consistent structure across operations.
*/

import type { ValidationResult } from "../tool-registry.js";
export interface CRUDResult<T> { success: boolean; data: T | null; changed: boolean; error?: string; }

/** Schema patterns for CRUD operations. */
export interface CRUDSchemas<T = unknown> {
  /** Create operation result: {success: boolean, data: T, error?: string} */
  create: {
    success: boolean;
    data: T;
    error?: string;
  };
  /** Read operation result: {success: boolean, data: T | null, error?: string} */
  read: {
    success: boolean;
    data: T | null;
    error?: string;
  };
  /** Update operation result: {success: boolean, data: T, changed: boolean, error?: string} */
  update: {
    success: boolean;
    data: T;
    changed: boolean;
    error?: string;
  };
  /** Delete operation result: {success: boolean, data: T | null, error?: string} */
  delete: {
    success: boolean;
    data: T | null;
    error?: string;
  };
}

/** Options for generating JSON-mode prompts. */
export interface JsonPromptOptions {
  /** The action description for the model. */
  action: string;
  /** Context information for the model. */
  context: string;
  /** Optional JSON schema for output validation. */
  schema?: any;
}

/** Options for parsing structured output. */
export interface ParseStructuredOutputOptions {
  /** The model output to parse. */
  output: string;
  /** JSON schema to validate against. */
  schema: any;
}

/** Options for validating output. */
export interface ValidateOutputOptions {
  /** The parsed output to validate. */
  output: any;
  /** JSON schema for validation. */
  schema: any;
}

/** CRUD result handler. */
export class CrudOutputHandler {
  /** Handle create operation output. */
  static handleCreate<T>(output: any): CRUDResult<T> {
    if (!output || !output.success) {
      return { success: false, data: null as T | null, changed: false, error: output.error || "Create operation failed" };
    }
    return { success: true, data: output.data, changed: true, error: undefined };
  }

  /** Handle read operation output. */
  static handleRead<T>(output: any): CRUDResult<T> {
    if (!output || !output.success) {
      return { success: false, data: null as T | null, changed: false, error: output.error || "Read operation failed" };
    }
    return { success: true, data: output.data ?? null, changed: false, error: undefined };
  }

  /** Handle update operation output. */
  static handleUpdate<T>(output: any): CRUDResult<T> {
    if (!output || !output.success) {
      return { success: false, data: null as T | null, changed: false, error: output.error || "Update operation failed" };
    }
    return { success: true, data: output.data, changed: output.changed ?? true, error: undefined };
  }

  /** Handle delete operation output. */
  static handleDelete<T>(output: any): CRUDResult<T> {
    if (!output || !output.success) {
      return { success: false, data: null as T | null, changed: false, error: output.error || "Delete operation failed" };
    }
    return { success: true, data: output.data, changed: true, error: undefined };
  }
}

/** Model Adapter Level 2 interface. */
export interface ModelAdapterLevel2 {
  /** Generate a prompt optimized for JSON-mode model responses. */
  generateJsonPrompt(options: JsonPromptOptions): string;
  /** Parse model output against a JSON Schema. */
  parseStructuredOutput(output: string, schema: any): any;
  /** Validate parsed output against an expected schema. */
  validateOutput(output: any, schema: any): ValidationResult;
  /** Handle CRUD operation results with consistent structure. */
  handleCrUDOutput(output: any): CRUDResult<any>;
}

/** Base implementation of ModelAdapterLevel2. */
export abstract class ModelAdapterLevel2Base implements ModelAdapterLevel2 {
  abstract getProviderId(): string;

  abstract generateJsonPrompt(options: JsonPromptOptions): string;

  abstract parseStructuredOutput(output: string, schema: any): any;

  abstract validateOutput(output: any, schema: any): ValidationResult;

  abstract handleCrUDOutput(output: any): CRUDResult<any>;
}

export default ModelAdapterLevel2Base;
