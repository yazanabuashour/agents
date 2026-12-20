import * as NodeCrypto from "node:crypto"

import { TASK_ID_PATTERN } from "../browser-protocol.ts"

export const RECEIPT_MARKER = "browser-receipt/v1"

const INTENT_CHOICES = new Set(["read", "act"])

const ROUTE_CHOICES = new Set([
  "public",
  "shared",
  "isolated",
  "preview",
  "desktop",
  "mixed",
  "not-run",
  "unknown",
])

const OUTCOME_CHOICES = new Set(["complete", "partial", "blocked", "unknown"])

const BLOCKER_CHOICES = new Set([
  "none",
  "setup",
  "service",
  "interaction",
  "auth",
  "challenge",
  "access",
  "rate-limit",
  "network",
  "site",
  "policy",
  "unknown",
])

const RECOVERY_CHOICES = new Set([
  "agent",
  "human",
  "unresolved",
  "not-needed",
  "unknown",
])

const CLEANUP_CHOICES = new Set([
  "verified",
  "failed",
  "not-applicable",
  "unknown",
])

const FIELDS = [
  "id",
  "scope",
  "site",
  "action",
  "intent",
  "route",
  "outcome",
  "blocker",
  "recovery",
  "cleanup",
  "retries",
  "challenges",
] as const

export const GROUP_KEYS = [
  "site",
  "action",
  "intent",
  "route",
  "outcome",
  "blocker",
  "recovery",
  "cleanup",
  "retries",
  "challenges",
] as const

type FieldKey = (typeof FIELDS)[number]

export type ReceiptRow = Record<FieldKey, string>

export interface RecordInput {
  readonly site?: string | undefined
  readonly action?: string | undefined
  readonly scope?: string | undefined
  readonly route?: string | undefined
  readonly intent?: string | undefined
  readonly outcome?: string | undefined
  readonly blocker?: string | undefined
  readonly recovery?: string | undefined
  readonly retries?: string | undefined
  readonly challenges?: string | undefined
}

const LABEL_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

const ID_PATTERN = /^[0-9a-f]{32}$/

const COUNT_PATTERN = /^(?:0|[1-9][0-9]*|unknown)$/

export const RECORD_PATTERN =
  /(?<![\w/-])browser-receipt\/v1 id=[^\s"\\]*(?:[ \t]+[^\s"\\]+){0,12}/g

export class CliUsageError extends Error {}

function checkPattern(pattern: RegExp, value: string, message: string): string {
  if (!pattern.test(value)) throw new CliUsageError(message)

  return value
}

function checkChoice(
  choices: ReadonlySet<string>,
  flag: string,
  value: string,
): string {
  if (!choices.has(value)) {
    throw new CliUsageError(
      `invalid ${flag} value '${value}' (choose from ${[...choices].join(", ")})`,
    )
  }

  return value
}

export function buildReceiptRow(input: RecordInput): ReceiptRow {
  if (input.site === undefined || input.action === undefined) {
    throw new CliUsageError("--site and --action are required")
  }

  if (input.intent === undefined || input.outcome === undefined) {
    throw new CliUsageError("--intent and --outcome are required")
  }

  const hasScope = input.scope !== undefined
  const hasRoute = input.route !== undefined

  if (hasScope === hasRoute) {
    throw new CliUsageError("specify exactly one of --scope or --route")
  }

  const site = checkPattern(
    LABEL_PATTERN,
    input.site,
    "use a short lowercase alias, not a URL or account name",
  )

  const action = checkPattern(
    LABEL_PATTERN,
    input.action,
    "use a short lowercase alias, not a URL or account name",
  )

  const scope =
    input.scope !== undefined
      ? checkPattern(TASK_ID_PATTERN, input.scope, "expected a browser-task ID")
      : "none"

  const route =
    input.route !== undefined
      ? checkChoice(ROUTE_CHOICES, "--route", input.route)
      : "unknown"

  const intent = checkChoice(INTENT_CHOICES, "--intent", input.intent)
  const outcome = checkChoice(OUTCOME_CHOICES, "--outcome", input.outcome)

  const blocker = checkChoice(
    BLOCKER_CHOICES,
    "--blocker",
    input.blocker ?? "unknown",
  )

  const recovery = checkChoice(
    RECOVERY_CHOICES,
    "--recovery",
    input.recovery ?? "unknown",
  )

  const retries = checkPattern(
    COUNT_PATTERN,
    input.retries ?? "unknown",
    "use a non-negative integer or unknown",
  )

  const challenges = checkPattern(
    COUNT_PATTERN,
    input.challenges ?? "unknown",
    "use a non-negative integer or unknown",
  )

  const cleanup =
    route === "public" || route === "not-run" ? "not-applicable" : "unknown"

  const id = NodeCrypto.randomUUID().replaceAll("-", "")

  return {
    id,
    scope,
    site,
    action,
    intent,
    route,
    outcome,
    blocker,
    recovery,
    cleanup,
    retries,
    challenges,
  }
}

export function decodeReceipt(line: string): ReceiptRow | undefined {
  const tokens = line.trim().split(/\s+/).slice(1)

  if (tokens.length !== FIELDS.length) return undefined

  const values = new Map<string, string>()

  for (let index = 0; index < FIELDS.length; index += 1) {
    const token = tokens[index]
    const expectedKey = FIELDS[index]

    if (token === undefined || expectedKey === undefined) return undefined

    const separator = token.indexOf("=")

    if (separator === -1) return undefined

    const key = token.slice(0, separator)
    const value = token.slice(separator + 1)

    if (key !== expectedKey) return undefined

    values.set(key, value)
  }

  const id = values.get("id") ?? ""
  const scope = values.get("scope") ?? ""
  const site = values.get("site") ?? ""
  const action = values.get("action") ?? ""
  const intent = values.get("intent") ?? ""
  const route = values.get("route") ?? ""
  const outcome = values.get("outcome") ?? ""
  const blocker = values.get("blocker") ?? ""
  const recovery = values.get("recovery") ?? ""
  const cleanup = values.get("cleanup") ?? ""
  const retries = values.get("retries") ?? ""
  const challenges = values.get("challenges") ?? ""

  if (
    !ID_PATTERN.test(id) ||
    !LABEL_PATTERN.test(site) ||
    !LABEL_PATTERN.test(action) ||
    (scope !== "none" && !TASK_ID_PATTERN.test(scope)) ||
    !INTENT_CHOICES.has(intent) ||
    !ROUTE_CHOICES.has(route) ||
    !OUTCOME_CHOICES.has(outcome) ||
    !BLOCKER_CHOICES.has(blocker) ||
    !RECOVERY_CHOICES.has(recovery) ||
    !CLEANUP_CHOICES.has(cleanup) ||
    !COUNT_PATTERN.test(retries) ||
    !COUNT_PATTERN.test(challenges)
  ) {
    return undefined
  }

  return {
    id,
    scope,
    site,
    action,
    intent,
    route,
    outcome,
    blocker,
    recovery,
    cleanup,
    retries,
    challenges,
  }
}

export function formatReceipt(row: ReceiptRow): string {
  return `${RECEIPT_MARKER} ${FIELDS.map((key) => `${key}=${row[key]}`).join(" ")}`
}

export function compareGroups(left: ReceiptRow, right: ReceiptRow): number {
  for (const key of GROUP_KEYS) {
    const a = left[key]
    const b = right[key]

    if (a < b) return -1

    if (a > b) return 1
  }

  return 0
}
