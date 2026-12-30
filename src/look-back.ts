import * as NodeOS from "node:os"
import * as NodePath from "node:path"
import * as NodeSqlite from "node:sqlite"
import * as NodeUtil from "node:util"

import { errorMessage } from "./json.ts"
import {
  append,
  calls,
  installedNames,
  matcher,
  readTranscripts,
  titles,
  usage,
  type Call,
  type Usage,
} from "./transcripts.ts"

const help = `Usage: look-back [--days N]        Compare the last N days (default 30) with the N before
       look-back [--days N] NAME   One tool, skill, or automation: use, failures, spend, your messages

Reads this machine's Claude Code, Codex, Pi, and Antigravity transcripts and T3 Code's messages.
A failure is any failed shell command that ran the tool, so another command in it may be to blame.
Antigravity records neither failures nor times, so its calls count on the day a conversation ended.
Spend is Claude Code tokens at list price, not a bill.`

const DAY_MS = 24 * 60 * 60 * 1000

const home = NodeOS.homedir()

function table(
  title: string,
  header: readonly string[],
  rows: ReadonlyArray<readonly string[]>,
) {
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...rows.map((row) => row[column]?.length ?? 0)),
  )

  const lines = [header, ...rows].map((row) =>
    row
      .map((cell, column) =>
        column === 0
          ? cell.padEnd(widths[column] ?? 0)
          : cell.padStart(widths[column] ?? 0),
      )
      .join("  "),
  )

  console.log(`\n## ${title}\n${lines.join("\n")}`)
}

const day = (at: number) => new Date(at).toLocaleDateString("sv")

function summarize(list: readonly Call[]) {
  return {
    days: new Set(list.map((call) => day(call.at))).size,
    failed: list.filter((call) => call.failure !== undefined).length,
    sessions: new Set(list.map((call) => call.session)).size,
  }
}

function spendTable(start: number, middle: number, only?: string) {
  const sources = new Map<string, Usage[]>()
  const runs = new Map<string, number>()

  for (const [session, messages] of usage) {
    const title = titles.get(session) ?? ""

    const source = /^(?:agent-run|checkpoint-review):/.test(title)
      ? title
      : "interactive"

    if (only !== undefined && !source.includes(only)) continue
    const inWindow = [...messages.values()].filter((item) => item.at >= start)

    if (inWindow.some((item) => item.at >= middle))
      runs.set(source, (runs.get(source) ?? 0) + 1)

    for (const item of inWindow) append(sources, source, item)
  }

  const dollars = (items: readonly Usage[]) =>
    `$${items.reduce((sum, item) => sum + (item.dollars ?? 0), 0).toFixed(2)}`

  const rows = [...sources]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([source, items]) => [
      source,
      String(runs.get(source) ?? 0),
      dollars(items.filter((item) => item.at >= middle)),
      dollars(items.filter((item) => item.at < middle)),
      String(items.filter((item) => item.dollars === undefined).length),
    ])

  if (rows.length > 0)
    table(
      "Claude spend at list price",
      ["source", "runs", "now", "before", "unpriced messages"],
      rows,
    )
}

function openT3() {
  return new NodeSqlite.DatabaseSync(
    NodePath.join(home, ".t3/userdata/statev2.sqlite"),
    { readOnly: true },
  )
}

function messagesByProject(start: number, middle: number) {
  const rows = openT3()
    .prepare(
      `select coalesce(p.title, 'no project') as project,
         sum(m.created_at >= :middle) as now, sum(m.created_at < :middle) as before
       from orchestration_v2_projection_messages m
       join orchestration_v2_message_search s on s.rowid = m.rowid
       join orchestration_v2_projection_threads t using (thread_id)
       left join projection_projects p using (project_id)
       where m.role = 'user' and m.created_at >= :start
       group by 1 order by 2 desc`,
    )
    .all({
      start: new Date(start).toISOString(),
      middle: new Date(middle).toISOString(),
    })

  table(
    "Messages you wrote in T3 Code",
    ["project", "now", "before"],
    rows.map((row) => [
      String(row["project"]),
      String(row["now"]),
      String(row["before"]),
    ]),
  )
}

function messagesAbout(name: string, start: number) {
  const rows = openT3()
    .prepare(
      `select m.created_at as at, t.thread_id as thread, t.title as title,
         json_extract(m.payload_json, '$.text') as body
       from orchestration_v2_message_search s
       join orchestration_v2_projection_messages m on m.rowid = s.rowid
       join orchestration_v2_projection_threads t using (thread_id)
       where orchestration_v2_message_search match :name
         and m.role = 'user' and m.created_at >= :start
       order by m.created_at desc`,
    )
    .all({ name: `"${name}"`, start: new Date(start).toISOString() })

  console.log(
    `\n## Your messages that mention ${name}: ${rows.length}, newest 25 shown`,
  )

  for (const row of rows.slice(0, 25)) {
    const body = String(row["body"]).replaceAll(/\s+/g, " ")
    const from = Math.max(0, body.toLowerCase().indexOf(name) - 150)
    console.log(
      `\n${day(Date.parse(String(row["at"])))} ${String(row["title"])} (${String(row["thread"])})\n  ${body.slice(from, from + 400)}`,
    )
  }
}

function overview(own: readonly string[], start: number, middle: number) {
  const rows = [...calls]
    .map(([name, list]) => ({
      name,
      now: summarize(list.filter((call) => call.at >= middle)),
      before: summarize(
        list.filter((call) => call.at >= start && call.at < middle),
      ),
      total: list.filter((call) => call.at >= middle).length,
    }))
    .sort(
      (a, b) =>
        b.now.days - a.now.days ||
        b.now.sessions - a.now.sessions ||
        b.before.days - a.before.days,
    )

  table(
    "Tools and skills agents used",
    ["name", "days", "before", "sessions", "before", "calls", "failed"],
    rows.map(({ name, now, before, total }) => [
      name,
      String(now.days),
      String(before.days),
      String(now.sessions),
      String(before.sessions),
      String(total),
      String(now.failed),
    ]),
  )
  console.log(
    `\nInstalled but not run by an agent in either window (timers or you may still use them):\n${own
      .filter((name) => !calls.has(name))
      .sort((a, b) => a.localeCompare(b))
      .join(" ")}`,
  )
  spendTable(start, middle)
  messagesByProject(start, middle)
}

function detail(name: string, start: number, middle: number) {
  const list = (calls.get(name) ?? []).filter((call) => call.at >= start)

  table(
    `${name}: use by window`,
    ["window", "days", "sessions", "calls", "failed"],
    [
      { label: "now", window: list.filter((call) => call.at >= middle) },
      { label: "before", window: list.filter((call) => call.at < middle) },
    ].map(({ label, window }) => {
      const { days, sessions, failed } = summarize(window)

      return [label, days, sessions, window.length, failed].map(String)
    }),
  )

  const failures = new Map<string, Call[]>()

  for (const call of list) {
    if (call.failure === undefined) continue
    const lines = call.failure.split(/\\+n|\n/).filter((line) => line.trim())

    const line =
      lines.find((value) =>
        /error|fail|denied|not found|invalid|unknown/i.test(value),
      ) ??
      lines.at(-1) ??
      "no output"

    append(
      failures,
      line.replaceAll(/[\da-f]{8,}|\d+/g, "#").slice(0, 160),
      call,
    )
  }

  console.log("\n## Commonest failures, with one session each")

  for (const [line, group] of [...failures]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 12))
    console.log(
      `${String(group.length).padStart(4)}  ${line}\n      ${group[0]?.session}`,
    )
  spendTable(start, middle, name)
  messagesAbout(name, start)
}

async function main() {
  const { values, positionals } = NodeUtil.parseArgs({
    allowPositionals: true,
    options: {
      days: { type: "string", default: "30" },
      help: { type: "boolean", short: "h" },
    },
  })

  const days = Number(values.days)
  const name = positionals[0]?.toLowerCase()

  if (values.help === true) {
    console.log(help)

    return
  }

  if (!Number.isInteger(days) || days < 1 || positionals.length > 1)
    throw new Error("expected --days N and at most one NAME; see --help")
  const middle = Date.now() - days * DAY_MS
  const start = middle - days * DAY_MS
  const { own, all } = await installedNames()
  await readTranscripts(matcher(name === undefined ? all : [name]), start)
  console.log(
    `Now: since ${day(middle)}. Before: ${day(start)} to ${day(middle)}.`,
  )

  if (name === undefined) overview(own, start, middle)
  else detail(name, start, middle)
}

try {
  await main()
} catch (error) {
  console.error(`look-back: ${errorMessage(error)}`)
  process.exitCode = 1
}
