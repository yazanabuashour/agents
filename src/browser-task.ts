import * as NodeChildProcess from "node:child_process"
import * as NodeCrypto from "node:crypto"
import * as NodeFSP from "node:fs/promises"
import * as NodeOS from "node:os"
import * as NodePath from "node:path"
import * as NodeProcess from "node:process"
import * as NodeUtil from "node:util"

import {
  errorMessage,
  isJsonArray,
  isJsonObject,
  isNumber,
  isString,
  parseJson,
  type JsonObject,
  type JsonValue,
} from "./json.ts"

const help = `Usage: browser-task start           Print a new task ID
       browser-task do ID COMMAND  Run any stock agent-browser command in that task
       browser-task finish ID      Close the task's tabs
       browser-task once COMMAND   Run one command, then close its tab
       browser-task takeover [ID]  Print the link where a person can use the browser
       browser-task pending        List unfinished task IDs`

const HOUR_MS = 60 * 60 * 1000

const ABANDONED_MS = 72 * HOUR_MS

const TAKEOVER_BACKEND = "http://127.0.0.1:6080"

const configPath = NodePath.join(
  NodeOS.homedir(),
  ".agent-browser",
  "config.json",
)

const runtimeDirectory = NodeProcess.env["XDG_RUNTIME_DIR"]

if (runtimeDirectory === undefined) {
  throw new Error("browser-task: XDG_RUNTIME_DIR is required")
}

const stateDirectory = NodePath.join(runtimeDirectory, "browser-task")

const unownedPath = NodePath.join(stateDirectory, "unowned")

const execFile = NodeUtil.promisify(NodeChildProcess.execFile)

type Send = (method: string, params?: JsonObject) => Promise<JsonObject>

interface Page {
  readonly id: string
  readonly opener: string | undefined
  readonly url: string
}

let running: NodeChildProcess.ChildProcess | undefined

// Stopping only the running command lets `once` close its tab.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (running === undefined) process.exit(1)

    running.kill(signal)
  })
}

const taskPath = (id: string) => NodePath.join(stateDirectory, `${id}.json`)

function field(value: JsonValue | undefined, key: string) {
  return isJsonObject(value) ? value[key] : undefined
}

function strings(value: JsonValue | undefined): string[] {
  return isJsonArray(value) ? value.filter(isString) : []
}

async function readTabs(id: string): Promise<string[]> {
  try {
    const record = await NodeFSP.readFile(taskPath(id), "utf8")

    return strings(field(parseJson(record), "targets"))
  } catch {
    throw new Error(`unknown task ${id}; run browser-task start`)
  }
}

async function saveTabs(id: string, targets: readonly string[]) {
  await NodeFSP.mkdir(stateDirectory, { mode: 0o700, recursive: true })
  await NodeFSP.writeFile(taskPath(id), JSON.stringify({ targets }))
}

async function taskIds(): Promise<string[]> {
  const names = await NodeFSP.readdir(stateDirectory).catch(() => [])

  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => NodePath.basename(name, ".json"))
}

async function withBrowser<T>(action: (send: Send) => Promise<T>): Promise<T> {
  const port = field(
    parseJson(await NodeFSP.readFile(configPath, "utf8")),
    "cdp",
  )

  if (!isString(port)) throw new Error(`${configPath} has no cdp port`)

  const version = await fetch(`http://127.0.0.1:${port}/json/version`)
  const url = field(parseJson(await version.text()), "webSocketDebuggerUrl")

  if (!isString(url)) throw new Error("the shared browser is not ready")

  const socket = new WebSocket(url)
  const replies = new Map<number, (reply: JsonValue) => void>()

  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve)
    socket.addEventListener("error", () =>
      reject(new Error("could not connect to the shared browser")),
    )
  })
  socket.addEventListener("message", ({ data }) => {
    const reply = parseJson(String(data))
    const id = field(reply, "id")

    if (isNumber(id)) replies.get(id)?.(reply)
  })

  const send: Send = async (method, params = {}) => {
    const id = replies.size + 1

    const reply = await new Promise<JsonValue>((resolve) => {
      replies.set(id, resolve)
      socket.send(JSON.stringify({ id, method, params }))
    })

    const result = field(reply, "result")

    if (!isJsonObject(result)) {
      throw new Error(`${method}: ${JSON.stringify(field(reply, "error"))}`)
    }

    return result
  }

  try {
    return await action(send)
  } finally {
    socket.close()
  }
}

async function openPages(send: Send): Promise<Page[]> {
  const { targetInfos } = await send("Target.getTargets")
  const pages: Page[] = []

  for (const info of isJsonArray(targetInfos) ? targetInfos : []) {
    const id = field(info, "targetId")
    const opener = field(info, "openerId")

    if (field(info, "type") === "page" && isString(id)) {
      pages.push({
        id,
        opener: isString(opener) ? opener : undefined,
        url: JSON.stringify(field(info, "url")),
      })
    }
  }

  return pages
}

function withPopups(tabs: readonly string[], pages: readonly Page[]) {
  const owned = new Set(tabs)

  for (let size = -1; size !== owned.size;) {
    size = owned.size

    for (const { id, opener } of pages) {
      if (opener !== undefined && owned.has(opener)) owned.add(id)
    }
  }

  return owned
}

async function closePages(send: Send, unwanted: ReadonlySet<string>) {
  const pages = await openPages(send)

  // Chrome exits with its last page.
  if (pages.every(({ id }) => unwanted.has(id))) {
    await send("Target.createTarget", { url: "about:blank" })
  }

  for (const { id } of pages) {
    if (unwanted.has(id)) await send("Target.closeTarget", { targetId: id })
  }
}

function stockArgs(id: string, args: readonly string[]) {
  return ["--config", configPath, "--session", id, ...args]
}

function stock(id: string, args: readonly string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    running = NodeChildProcess.spawn("agent-browser", stockArgs(id, args), {
      stdio: "inherit",
    })
    running.once("error", reject)
    running.once("close", (code) => {
      running = undefined
      resolve(code ?? 1)
    })
  })
}

async function activeTab(id: string): Promise<string[]> {
  const { stdout } = await execFile(
    "agent-browser",
    stockArgs(id, ["--json", "tab", "list"]),
  )

  const tabs = field(field(parseJson(stdout), "data"), "tabs")

  const active = isJsonArray(tabs)
    ? tabs.find((tab) => field(tab, "active"))
    : undefined

  return [field(active, "targetId")].filter(isString)
}

async function run(id: string, args: readonly string[]): Promise<number> {
  if (args.find((arg) => !arg.startsWith("-")) === "close") return finish(id)

  const tabs = await readTabs(id)
  const before = new Set((await withBrowser(openPages)).map((page) => page.id))
  const code = await stock(id, args)
  const pages = await withBrowser(openPages)

  // Popups name their opener; a tab the task opened itself is new and active.
  if (pages.some((page) => page.opener === undefined && !before.has(page.id))) {
    tabs.push(...(await activeTab(id)).filter((tab) => !before.has(tab)))
  }

  await saveTabs(id, [...withPopups(tabs, pages)])

  return code
}

async function finish(id: string): Promise<number> {
  const tabs = await readTabs(id)

  await withBrowser(async (send) =>
    closePages(send, withPopups(tabs, await openPages(send))),
  )
  await execFile("agent-browser", stockArgs(id, ["close"]))
  await NodeFSP.rm(taskPath(id))

  return 0
}

async function closeAbandoned() {
  const now = Date.now()
  const owned: string[] = []

  for (const id of await taskIds()) {
    const { mtimeMs } = await NodeFSP.stat(taskPath(id))

    if (now - mtimeMs > ABANDONED_MS) await finish(id)
    else owned.push(...(await readTabs(id)))
  }

  const firstSeen = parseJson(
    await NodeFSP.readFile(unownedPath, "utf8").catch(() => "{}"),
  )

  await withBrowser(async (send) => {
    const pages = await openPages(send)
    const kept = withPopups(owned, pages)
    const unowned = new Map<string, number>()
    const abandoned = new Set<string>()

    for (const { id, url } of pages) {
      // Navigating restarts the clock.
      const key = `${id} ${url}`
      const seen = field(firstSeen, key)
      const since = isNumber(seen) ? seen : now

      if (kept.has(id)) continue

      if (now - since > ABANDONED_MS) abandoned.add(id)
      else unowned.set(key, since)
    }

    if (abandoned.size > 0) await closePages(send, abandoned)

    await NodeFSP.writeFile(
      unownedPath,
      JSON.stringify(Object.fromEntries(unowned)),
    )
  })
}

async function start(): Promise<string> {
  const id = `bt-${NodeCrypto.randomUUID().slice(0, 8)}`

  await saveTabs(id, [])
  await closeAbandoned().catch((cause: unknown) => {
    console.error(`browser-task: skipped tab cleanup: ${errorMessage(cause)}`)
  })

  return id
}

async function once(args: readonly string[]): Promise<number> {
  const id = await start()

  try {
    return await run(id, args)
  } finally {
    await finish(id)
  }
}

async function takeover(id: string | undefined): Promise<number> {
  if (id !== undefined) {
    for (const targetId of await activeTab(id)) {
      await withBrowser((send) => send("Target.activateTarget", { targetId }))
    }
  }

  const { stdout } = await execFile("tailscale", ["serve", "status", "--json"])
  const sites = field(parseJson(stdout), "Web")

  const host = Object.entries(isJsonObject(sites) ? sites : {}).find(
    ([, site]) =>
      field(field(field(site, "Handlers"), "/"), "Proxy") === TAKEOVER_BACKEND,
  )?.[0]

  if (host === undefined) {
    throw new Error(`Tailscale does not serve ${TAKEOVER_BACKEND}`)
  }

  console.log(
    `https://${host}/vnc.html?autoconnect=true&reconnect=true&resize=scale`,
  )

  return 0
}

async function main(argv: readonly string[]): Promise<number> {
  const [action, id, ...args] = argv

  if (action === "start") {
    console.log(await start())

    return 0
  }

  if (action === "pending") {
    for (const task of await taskIds()) console.log(task)

    return 0
  }

  if (action === "takeover") return takeover(id)

  if (action === "once" && id !== undefined) return once([id, ...args])

  if (action === "do" && id !== undefined) return run(id, args)

  if (action === "finish" && id !== undefined) return finish(id)

  console.log(help)

  return action === undefined || action === "--help" ? 0 : 1
}

try {
  process.exitCode = await main(NodeProcess.argv.slice(2))
} catch (cause) {
  console.error(`browser-task: ${errorMessage(cause)}`)
  process.exitCode = 1
}
