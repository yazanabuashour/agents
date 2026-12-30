type JsonPrimitive = string | number | boolean | null

export type JsonValue = JsonPrimitive | JsonArray | JsonObject

type JsonArray = readonly JsonValue[]

export type JsonObject = { readonly [key: string]: JsonValue }

export function isString(value: unknown): value is string {
  return typeof value === "string"
}

export function isNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number"
}

export function isJsonObject(
  value: JsonValue | undefined,
): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isJsonArray(value: JsonValue | undefined): value is JsonArray {
  return Array.isArray(value)
}

export function parseJson(text: string): JsonValue {
  // SAFETY: JSON.parse returns only valid JSON values or throws SyntaxError.
  return JSON.parse(text) as JsonValue
}

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
