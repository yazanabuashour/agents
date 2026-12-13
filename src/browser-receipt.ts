import * as NodeFS from "node:fs"
import * as NodeProcess from "node:process"
import * as NodeReadline from "node:readline"
import * as NodeUtil from "node:util"

import type { CleanupStatus } from "./browser-protocol.ts"
import {
  CliUsageError,
  GROUP_KEYS,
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

const usageHelp = `Usage: browser-receipt record --site ALIAS --action ALIAS (--scope ID | --route ROUTE) --intent INTENT --outcome OUTCOME [--blocker BLOCKER] [--recovery RECOVERY] [--retries N] [--challenges N]
       browser-receipt report PATH...`

async function readLinesFromSource(
  sourcePath: string,
  onLine: (line: string) => void,
): Promise<void> {
  const stream =
    sourcePath === "-"
      ? NodeProcess.stdin
      : NodeFS.createReadStream(sourcePath, { encoding: "utf8" })

  if (sourcePath !== "-") {
    await new Promise<void>((resolve, reject) => {
      stream.once("open", () => resolve())
      stream.once("error", reject)
    })
  } else {
    stream.setEncoding("utf8")
  }

  const reader = NodeReadline.createInterface({
    input: stream,
    crlfDelay: Number.POSITIVE_INFINITY,
  })

  try {
    for await (const line of reader) onLine(line)
  } finally {
    reader.close()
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

async function runReport(paths: readonly string[]): Promise<void> {
  if (paths.length === 0) {
    throw new CliUsageError("report requires at least one path or '-'")
  }

  const rows = new Map<string, ReceiptRow>()
  const shared = new Set<string>()
  const cleanup = new Map<string, Set<CleanupStatus>>()
  let malformed = 0

  for (const sourcePath of paths) {
    const calls = new Map<string, TaskCall>()

    try {
      await readLinesFromSource(sourcePath, (line) => {
        if (line.trimStart().startsWith("{")) {
          const parsed = tryParseJsonObject(line)

          if (parsed !== undefined) {
            for (const event of shellEvents(parsed)) {
              if (event.command !== undefined) {
                const matched = matchTaskCommand(event.command)

                if (matched !== undefined) calls.set(event.callId, matched)
              } else if (event.output !== undefined) {
                const call = calls.get(event.callId)

                if (call !== undefined) {
                  calls.delete(event.callId)
                  recordTaskResult(call, event.output, shared, cleanup)
                }
              }
            }
          }
        }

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
      throw new CliUsageError(errorMessage(cause))
    }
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
