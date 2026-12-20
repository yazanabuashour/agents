import * as NodeFS from "node:fs"
import * as NodeProcess from "node:process"
import * as NodeUtil from "node:util"

import type { CleanupStatus } from "./browser-protocol.ts"
import {
  CliUsageError,
  GROUP_KEYS,
  RECEIPT_MARKER,
  RECORD_PATTERN,
  buildReceiptRow,
  compareGroups,
  decodeReceipt,
  formatReceipt,
  type ReceiptRow,
} from "./browser-receipt/schema.ts"
import {
  matchTaskCommand,
  recordTaskResult,
  shellEvents,
  type TaskCall,
} from "./browser-receipt/transcript.ts"
import { errorMessage, tryParseJsonObject } from "./json.ts"

const MAX_LINE_BYTES = 64 * 1024 * 1024

const RECEIPT_MARKER_BYTES = Buffer.from(RECEIPT_MARKER)

const TASK_MARKER_BYTES = Buffer.from("browser-task")

const usageHelp = `Usage: browser-receipt record --site ALIAS --action ALIAS (--scope ID | --route ROUTE) --intent INTENT --outcome OUTCOME [--blocker BLOCKER] [--recovery RECOVERY] [--retries N] [--challenges N]
       browser-receipt report PATH...`

class LineLimitError extends Error {}

interface PendingCall {
  readonly call: TaskCall
  readonly needle: Buffer
}

function hasPendingCall(
  lineBytes: Buffer,
  calls: ReadonlyMap<string, PendingCall>,
): boolean {
  for (const { needle } of calls.values()) {
    if (lineBytes.includes(needle)) return true
  }

  return false
}

async function readLinesFromSource(
  sourcePath: string,
  onLine: (lineBytes: Buffer) => void,
): Promise<void> {
  const fileStream =
    sourcePath === "-" ? undefined : NodeFS.createReadStream(sourcePath)

  const stream: NodeJS.ReadableStream = fileStream ?? NodeProcess.stdin

  let buffered: Buffer[] = []
  let bufferedBytes = 0

  const emit = (lineBytes: Buffer) => {
    const trimmed =
      lineBytes.length > 0 && lineBytes.at(-1) === 0x0d
        ? lineBytes.subarray(0, -1)
        : lineBytes

    onLine(trimmed)
  }

  const flush = () => {
    const first = buffered[0]

    if (first === undefined) return

    emit(buffered.length === 1 ? first : Buffer.concat(buffered, bufferedBytes))
    buffered = []
    bufferedBytes = 0
  }

  try {
    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
      let offset = 0

      while (offset < chunk.length) {
        const newline = chunk.indexOf(0x0a, offset)

        const piece = chunk.subarray(
          offset,
          newline === -1 ? chunk.length : newline,
        )

        if (bufferedBytes + piece.length > MAX_LINE_BYTES) {
          throw new LineLimitError(
            `${sourcePath}: transcript line exceeds ${MAX_LINE_BYTES} byte limit`,
          )
        }

        if (newline === -1) {
          buffered.push(piece)
          bufferedBytes += piece.length
          break
        }

        if (buffered.length === 0) {
          emit(piece)
        } else {
          if (piece.length > 0) {
            buffered.push(piece)
            bufferedBytes += piece.length
          }

          flush()
        }

        offset = newline + 1
      }
    }

    flush()
  } finally {
    fileStream?.destroy()
  }
}

function parseReportArgs(args: readonly string[]) {
  try {
    return NodeUtil.parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
      },
    })
  } catch (cause) {
    throw new CliUsageError(errorMessage(cause))
  }
}

async function scanTranscript(
  sourcePath: string,
  rows: Map<string, ReceiptRow>,
  shared: Set<string>,
  cleanup: Map<string, Set<CleanupStatus>>,
): Promise<number> {
  const calls = new Map<string, PendingCall>()
  let malformed = 0

  try {
    await readLinesFromSource(sourcePath, (lineBytes) => {
      const hasReceipt = lineBytes.includes(RECEIPT_MARKER_BYTES)

      const hasTask =
        lineBytes.includes(TASK_MARKER_BYTES) ||
        hasPendingCall(lineBytes, calls)

      if (!hasReceipt && !hasTask) return

      const line = lineBytes.toString("utf8")

      if (hasTask && line.trimStart().startsWith("{")) {
        const parsed = tryParseJsonObject(line)

        if (parsed !== undefined) {
          for (const event of shellEvents(parsed)) {
            if (event.command !== undefined) {
              const matched = matchTaskCommand(event.command)

              if (matched !== undefined) {
                calls.set(event.callId, {
                  call: matched,
                  needle: Buffer.from(
                    JSON.stringify(event.callId).slice(1, -1),
                  ),
                })
              }
            } else if (event.output !== undefined) {
              const pending = calls.get(event.callId)

              if (pending !== undefined) {
                calls.delete(event.callId)
                recordTaskResult(pending.call, event.output, shared, cleanup)
              }
            }
          }
        }
      }

      if (!hasReceipt) return

      for (const match of line.matchAll(RECORD_PATTERN)) {
        const row = decodeReceipt(match[0])

        if (row === undefined) {
          malformed += 1
          continue
        }

        if (!rows.has(row.id)) rows.set(row.id, row)
      }
    })
  } catch (cause) {
    if (cause instanceof LineLimitError) throw cause

    throw new CliUsageError(`${sourcePath}: ${errorMessage(cause)}`)
  }

  return malformed
}

async function runReport(paths: readonly string[]): Promise<void> {
  if (paths.length === 0) {
    throw new CliUsageError("report requires at least one path or '-'")
  }

  const rows = new Map<string, ReceiptRow>()
  const shared = new Set<string>()
  const cleanup = new Map<string, Set<CleanupStatus>>()
  let malformed = 0

  for (const sourcePath of paths) {
    malformed += await scanTranscript(sourcePath, rows, shared, cleanup)
  }

  const counts = new Map<string, { row: ReceiptRow; count: number }>()
  const receiptScopes = new Set<string>()

  for (const row of rows.values()) {
    const scope = row.scope

    receiptScopes.add(scope)

    if (shared.has(scope)) row.route = "shared"

    const cleanupStatuses = cleanup.get(scope)

    if (cleanupStatuses !== undefined && cleanupStatuses.size > 0) {
      row.cleanup = cleanupStatuses.has("verified") ? "verified" : "failed"
    }

    const key = GROUP_KEYS.map((field) => row[field]).join("\0")
    const entry = counts.get(key)

    if (entry === undefined) counts.set(key, { row, count: 1 })
    else entry.count += 1
  }

  let sharedWithoutReceipts = 0

  for (const scope of shared) {
    if (!receiptScopes.has(scope)) sharedWithoutReceipts += 1
  }

  const sortedGroups = [...counts.values()]
    .sort((left, right) => compareGroups(left.row, right.row))
    .map(({ row, count }) => ({
      site: row.site,
      action: row.action,
      intent: row.intent,
      route: row.route,
      outcome: row.outcome,
      blocker: row.blocker,
      recovery: row.recovery,
      cleanup: row.cleanup,
      retries: row.retries,
      challenges: row.challenges,
      count,
    }))

  console.log(
    JSON.stringify(
      {
        coverage: "recorded-only",
        receipts: rows.size,
        malformed,
        shared_scopes_without_receipts: sharedWithoutReceipts,
        groups: sortedGroups,
      },
      null,
      2,
    ),
  )
}

function parseRecordArgs(args: readonly string[]) {
  try {
    return NodeUtil.parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: false,
      options: {
        site: { type: "string" },
        action: { type: "string" },
        scope: { type: "string" },
        route: { type: "string" },
        intent: { type: "string" },
        outcome: { type: "string" },
        blocker: { type: "string" },
        recovery: { type: "string" },
        retries: { type: "string" },
        challenges: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }).values
  } catch (cause) {
    throw new CliUsageError(errorMessage(cause))
  }
}

function runRecord(args: readonly string[]): void {
  const values = parseRecordArgs(args)

  if (values.help === true) {
    console.log(usageHelp)

    return
  }

  console.log(formatReceipt(buildReceiptRow(values)))
}

async function main(argv: readonly string[]): Promise<void> {
  const [command, ...rest] = argv

  if (command === "--help" || command === "-h") {
    console.log(usageHelp)

    return
  }

  if (command === "record") {
    runRecord(rest)

    return
  }

  if (command === "report") {
    const parsed = parseReportArgs(rest)

    if (parsed.values.help === true) {
      console.log(usageHelp)

      return
    }

    await runReport(parsed.positionals)

    return
  }

  throw new CliUsageError(usageHelp)
}

try {
  await main(NodeProcess.argv.slice(2))
} catch (cause) {
  console.error(`browser-receipt: ${errorMessage(cause)}`)
  process.exitCode = cause instanceof CliUsageError ? 2 : 1
}
