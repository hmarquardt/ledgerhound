/**
 * A deliberately small JSON-Schema subset validator.
 *
 * The agent boundary must reject malformed or oversized input *before* a tool runs.
 * A hand-written validator keeps the dependency footprint at zero and makes the
 * accepted shape obvious in review: object with typed, optionally enumerated
 * properties; nothing clever.
 */

export interface PropertySchema {
  readonly type: "string" | "number" | "boolean";
  readonly description?: string;
  readonly enum?: readonly string[];
  readonly pattern?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
}

export interface ObjectSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, PropertySchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

export class ValidationError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "ValidationError";
    this.path = path;
  }
}

export type ValidatedArgs = Record<string, string | number | boolean>;

export function validateArgs(schema: ObjectSchema, input: unknown): ValidatedArgs {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new ValidationError("args", "expected an object");
  }
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(key in schema.properties)) {
      throw new ValidationError(key, "unknown property");
    }
  }
  const out: ValidatedArgs = {};
  for (const key of schema.required ?? []) {
    if (record[key] === undefined || record[key] === null) {
      throw new ValidationError(key, "is required");
    }
  }
  for (const [key, property] of Object.entries(schema.properties)) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== property.type) {
      throw new ValidationError(key, `expected ${property.type}`);
    }
    if (typeof value === "string") {
      if (property.maxLength !== undefined && value.length > property.maxLength) {
        throw new ValidationError(key, `exceeds ${property.maxLength} characters`);
      }
      if (property.minLength !== undefined && value.length < property.minLength) {
        throw new ValidationError(key, `shorter than ${property.minLength} characters`);
      }
      if (property.enum && !property.enum.includes(value)) {
        throw new ValidationError(key, `must be one of ${property.enum.join(", ")}`);
      }
      if (property.pattern && !new RegExp(property.pattern).test(value)) {
        throw new ValidationError(key, `does not match ${property.pattern}`);
      }
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new ValidationError(key, "must be finite");
      if (property.minimum !== undefined && value < property.minimum) {
        throw new ValidationError(key, `below ${property.minimum}`);
      }
      if (property.maximum !== undefined && value > property.maximum) {
        throw new ValidationError(key, `above ${property.maximum}`);
      }
    }
    out[key] = value as string | number | boolean;
  }
  return out;
}
