import * as NodeChildProcess from "node:child_process"
import * as NodeEvents from "node:events"
import * as NodeFSP from "node:fs/promises"
import * as NodeOS from "node:os"
import * as NodePath from "node:path"
import * as NodeReadline from "node:readline"

import {
  isJsonArray,
  isJsonObject,
  isNumber,
  isString,
  parseJson,
  type JsonValue,
} from "./json.ts"

const home = NodeOS.homedir()

// Dollars per million tokens: input, output, cache read.
const PRICES = new Map<string, readonly [number, number, number]>(
  Object.entries({
    "claude-fable-5-2": [8, 40, 0.2],
    "claude-haiku-5-5": [0.1, 0.5, 0.01],
    "claude-opus-5-5": [4, 20, 0.2],
    "claude-opus-5-6": [4, 20, 0.2],
    "claude-sonnet-5-5": [2, 10, 0.1],
    "claude-sonnet-5-6": [2, 10, 0.1],
  } as const),
)

const JSON_STORES = [
  {
    roots: [".claude/projects"],
    pattern:
      '"type":"tool_use"|"is_error":true|"usage":\\{|^\\{"type":"custom-title"',
  },
  {
    // The anchor skips compaction records, which repeat the whole conversation.
    roots: [".codex/sessions", ".codex/archived_sessions"],
    pattern:
      '^\\{"timestamp":"[^"]+",("ordinal":\\d+,)?"type":"response_item","payload":\\{"type":"(custom_tool|function)_call(",|_output".*(exit_code\\\\*":|exited with code )[1-9])',
  },
  {
    roots: [".pi/agent/sessions"],
    pattern: '"type":"toolCall"|"isError":true',
  },
]

const ANTIGRAVITY_ROOTS = [
  ".gemini/antigravity-cli/conversations",
  ".t3/userdata/providers/antigravity",
]

export interface Call {
  readonly at: number
  readonly session: string
  failure?: string
}

export interface Usage {
  readonly at: number
  readonly dollars: number | undefined
}

export const calls = new Map<string, Call[]>()

const callsById = new Map<string, Call[]>()

// Claude Code repeats a message's usage on each of its lines, so key by message.
export const usage = new Map<string, Map<string, Usage>>()

export const titles = new Map<string, string>()

function get(value: JsonValue | undefined, ...keys: readonly string[]) {
  let found = value

  for (const key of keys) found = isJsonObject(found) ? found[key] : undefined

  return found
}

function text(value: JsonValue | undefined): string {
  if (isString(value)) return value

  return value === undefined ? "" : JSON.stringify(value)
}

function count(value: JsonValue | undefined): number {
  return isNumber(value) ? value : 0
}

export function append<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key)

  if (list) list.push(value)
  else map.set(key, [value])
}

export async function installedNames() {
  const list = async (directory: string) =>
    NodeFSP.readdir(NodePath.join(home, directory)).catch(() => [])

  const own = [
    ...(await list(".local/bin")),
    ...(await list(".agents/skills")),
  ].filter((name) => /^[a-z][\w-]+$/.test(name))

  return { own, all: [...own, ...(await list(".local/share/mise/shims"))] }
}

export function matcher(names: readonly string[]) {
  const name = `(${[...new Set(names)]
    .sort((a, b) => b.length - a.length)
    .map((value) => value.replaceAll(/[^\w-]/g, String.raw`\$&`))
    .join("|")})`

  const start = String.raw`^|[\n;&(\x60{]|\|\s|\\n|\b(?:cmd|command)["']?\s*:\s*["']|\s-l?c ["']|\b(?:sudo|exec|xargs|timeout \S+) `

  return new RegExp(
    String.raw`(?:${start})\s*(?:\w+=\S+ +)*(?:[~\w.$/-]*/)?${name}(?=$|[\s;&)"'\x60\\])(?!\s*[=:,.)])|skills/${name}/SKILL\.md`,
    "g",
  )
}

function record(
  command: string,
  names: RegExp,
  call: Call,
  id: string | undefined,
) {
  const found = new Set<string>()

  for (const match of command.matchAll(names)) {
    const name = match[1] ?? match[2]

    if (name !== undefined) found.add(name)
  }

  for (const name of found) append(calls, name, call)

  if (found.size > 0 && id !== undefined) append(callsById, id, call)
}

async function recentFiles(root: string, extension: string, since: number) {
  const entries = await NodeFSP.readdir(NodePath.join(home, root), {
    recursive: true,
    withFileTypes: true,
  }).catch(() => [])

  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
      .map(async (entry) => {
        const path = NodePath.join(entry.parentPath, entry.name)
        const stat = await NodeFSP.stat(path).catch(() => undefined)

        return { path, at: stat?.mtimeMs ?? 0 }
      }),
  )

  return files.filter((file) => file.at >= since)
}

async function search(
  paths: readonly string[],
  options: readonly string[],
  onLine: (path: string, line: string) => void,
) {
  if (paths.length === 0) return

  const child = NodeChildProcess.spawn(
    "xargs",
    ["-0", "rg", "--no-config", "-a", "-N", "-H", "-0", ...options, "--"],
    { stdio: ["pipe", "pipe", "inherit"] },
  )

  const closed = NodeEvents.once(child, "close")
  child.stdin.end(paths.join("\0"))

  for await (const row of NodeReadline.createInterface({
    input: child.stdout,
    crlfDelay: Infinity,
  })) {
    const end = row.indexOf("\0")
    onLine(row.slice(0, end), row.slice(end + 1))
  }

  await closed
}

function readUsage(row: JsonValue | undefined, session: string, at: number) {
  const tokens = get(row, "message", "usage")
  const id = get(row, "message", "id")
  const model = text(get(row, "message", "model"))

  if (!isJsonObject(tokens) || !isString(id) || model === "<synthetic>") return
  const price = PRICES.get(model)
  const hour = count(get(tokens, "cache_creation", "ephemeral_1h_input_tokens"))
  const written = count(tokens["cache_creation_input_tokens"])

  const dollars =
    price === undefined
      ? undefined
      : (price[0] *
          (count(tokens["input_tokens"]) + 1.25 * (written - hour) + 2 * hour) +
          price[1] * count(tokens["output_tokens"]) +
          price[2] * count(tokens["cache_read_input_tokens"])) /
        1e6

  const messages = usage.get(session) ?? new Map<string, Usage>()
  messages.set(id, { at, dollars })
  usage.set(session, messages)
}

function readFailure(id: JsonValue | undefined, output: JsonValue | undefined) {
  const words = isJsonArray(output)
    ? output.map((part) => text(get(part, "text"))).join("\n")
    : text(output)

  // Codex wraps a command's output in a JSON string.
  for (const call of callsById.get(text(id)) ?? [])
    call.failure = words.replace(/^[^]*?"output":"/, "")
}

// A session still being written can end mid-line, and Antigravity stores some raw control characters.
function parse(line: string): JsonValue | undefined {
  try {
    return parseJson(line)
  } catch {
    return undefined
  }
}

function readRow(path: string, line: string, names: RegExp, since: number) {
  const row = parse(line)

  const session = text(get(row, "sessionId")) || path

  if (get(row, "type") === "custom-title") {
    titles.set(session, text(get(row, "customTitle")))

    return
  }

  const at = Date.parse(text(get(row, "timestamp")))

  if (at < since) return
  readUsage(row, session, at)
  const message = get(row, "message") ?? get(row, "payload")
  const content = get(message, "content")

  for (const part of [
    message,
    ...(isJsonArray(content) ? content : []),
  ] as const) {
    const type = text(get(part, "type"))

    if (type === "tool_use" || type === "toolCall") {
      const input = get(part, "input") ?? get(part, "arguments")
      const skill = get(input, "skill")

      record(
        isString(skill)
          ? `skills/${skill}/SKILL.md`
          : text(get(input, "command") ?? input),
        names,
        { at, session },
        text(get(part, "id")),
      )
    } else if (type.endsWith("_call")) {
      record(
        text(get(part, "input") ?? get(part, "arguments")),
        names,
        { at, session },
        text(get(part, "call_id")),
      )
    } else if (type.endsWith("_call_output")) {
      readFailure(get(part, "call_id"), get(part, "output"))
    } else if (get(part, "is_error") === true) {
      readFailure(get(part, "tool_use_id"), get(part, "content"))
    } else if (get(part, "isError") === true) {
      readFailure(get(part, "toolCallId"), get(part, "content"))
    }
  }
}

export async function readTranscripts(names: RegExp, since: number) {
  await Promise.all(
    JSON_STORES.map(async ({ roots, pattern }) => {
      const files = await Promise.all(
        roots.map((root) => recentFiles(root, ".jsonl", since)),
      )

      await search(
        files.flat().map((file) => file.path),
        ["-e", pattern],
        (path, line) => {
          readRow(path, line, names, since)
        },
      )
    }),
  )

  const conversations = (
    await Promise.all(
      ANTIGRAVITY_ROOTS.map((root) => recentFiles(root, ".db", since)),
    )
  ).flat()

  const endedAt = new Map(conversations.map((file) => [file.path, file.at]))
  const seen = new Set<string>()

  await search(
    [...endedAt.keys()],
    ["-o", "-e", String.raw`"CommandLine":"(\\.|[^"\\])*"`],
    (path, line) => {
      if (seen.has(path + line)) return
      seen.add(path + line)
      record(
        text(get(parse(`{${line}}`), "CommandLine")),
        names,
        { at: endedAt.get(path) ?? 0, session: path },
        undefined,
      )
    },
  )
}
