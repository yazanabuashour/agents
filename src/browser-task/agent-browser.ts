import * as NodeChildProcess from "node:child_process"
import * as NodeFSP from "node:fs/promises"
import * as NodeOS from "node:os"
import * as NodePath from "node:path"
import * as NodeProcess from "node:process"

import {
  errorMessage,
  isJsonObject,
  isNumber,
  isString,
  parseJson,
  tryParseJsonObject,
  type JsonObject,
} from "../json.ts"
import { validPort } from "./cdp.ts"
import type { TaskState } from "./state.ts"

const configPath = NodePath.join(
  NodeOS.homedir(),
  ".agent-browser",
  "config.json",
)

const sanitizedEnv: NodeJS.ProcessEnv = Object.fromEntries(
  Object.entries(NodeProcess.env).filter(
    ([key]) => !key.startsWith("AGENT_BROWSER_"),
  ),
)

const outsideScope = new Set([
  "batch",
  "chat",
  "close",
  "connect",
  "dashboard",
  "doctor",
  "exit",
  "flow",
  "install",
  "mcp",
  "plugin",
  "quit",
  "session",
  "tab",
  "upgrade",
  "window",
])

const scopeFlag =
  /^(?:--(?:all|auto-connect|cdp(?:-headers)?|config|engine|namespace|new-tab|no-auto-connect|no-pin-tab|pin-tab|profile|provider|relaunch|restore(?:-[\w-]+)?|session(?:-name)?|state)|-p)(?:=|$)/

const waitStates = new Set(["visible", "hidden", "attached", "detached"])

const CONTROL_TIMEOUT_MS = 15_000

const KILL_AFTER_MS = 2_000

type SignalName = "SIGINT" | "SIGTERM"

let activeSignal: SignalName | undefined

let activeCommand: NodeChildProcess.ChildProcess | undefined

for (const name of ["SIGINT", "SIGTERM"] as const) {
  process.on(name, () => {
    activeSignal ??= name

    if (activeCommand !== undefined && !activeCommand.killed) {
      activeCommand.kill(name)
    }
  })
}

export function isInterrupted(): boolean {
  return activeSignal !== undefined
}

export function guard(): void {
  if (activeSignal !== undefined) throw new Error("interrupted")
}

export function exitCodeForSignal(fallback: number): number {
  if (activeSignal === "SIGINT") return 130

  if (activeSignal === "SIGTERM") return 143

  return fallback
}

export function validatePageArgs(args: readonly string[]): void {
  const [command, selector, flag, value] = args

  const waitState =
    command === "wait" &&
    selector !== undefined &&
    selector !== "" &&
    !selector.startsWith("-") &&
    flag === "--state" &&
    value !== undefined &&
    waitStates.has(value)

  if (
    command === undefined ||
    command === "" ||
    command.startsWith("-") ||
    outsideScope.has(command) ||
    args.some(
      (arg, index) => scopeFlag.test(arg) && !(index === 2 && waitState),
    )
  ) {
    throw new Error(
      "use a page command; use browser-task for tab and session operations",
    )
  }
}

export async function readConfiguredPort(): Promise<number> {
  const payload = parseJson(await NodeFSP.readFile(configPath, "utf8"))
  const input = isJsonObject(payload) ? payload["cdp"] : undefined
  const text = isString(input) ? input : isNumber(input) ? String(input) : ""
  const port = /^[1-9][0-9]*$/.test(text) ? Number(text) : 0

  if (!validPort(port)) {
    throw new Error("expected a local CDP port in the shared browser config")
  }

  return port
}

export function browserCommand(
  state: TaskState,
  args: readonly string[],
): Promise<number> {
  guard()

  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(
      "agent-browser",
      [
        "--config",
        configPath,
        "--cdp",
        state.url,
        "--session",
        state.id,
        ...args,
      ],
      { env: sanitizedEnv, stdio: "inherit" },
    )

    activeCommand = child
    child.once("error", (cause) => {
      if (activeCommand === child) activeCommand = undefined

      reject(
        new Error(`could not run stock agent-browser: ${errorMessage(cause)}`),
      )
    })
    child.once("close", (code) => {
      if (activeCommand === child) activeCommand = undefined

      resolve(code ?? 1)
    })
  })
}

function controlErrorDetail(
  reply: JsonObject | undefined,
  code: number | null,
  signal: NodeJS.Signals | null,
): string {
  const replyError = reply !== undefined ? reply["error"] : undefined

  if (isString(replyError) && replyError.trim() !== "") {
    return replyError.trim()
  }

  if (signal !== null) return `terminated by ${signal}`

  if (code !== null && code !== 0) return `exit code ${code}`

  return "unconfirmed reply"
}

export function browserJson(
  state: TaskState,
  args: readonly string[],
  cleanup = false,
): Promise<JsonObject> {
  if (!cleanup) guard()

  const label = args.at(-2) ?? args[0] ?? "command"

  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(
      "agent-browser",
      [
        "--config",
        configPath,
        "--cdp",
        state.url,
        "--session",
        state.id,
        "--json",
        ...args,
      ],
      { env: sanitizedEnv, stdio: ["ignore", "pipe", "inherit"] },
    )

    if (!cleanup) activeCommand = child

    let output = ""
    let settled = false
    let timedOut = false
    let killTimer: ReturnType<typeof setTimeout> | undefined

    const finish = (error: Error | null, result?: JsonObject) => {
      if (settled) return

      settled = true
      clearTimeout(timeoutTimer)

      if (killTimer !== undefined) clearTimeout(killTimer)

      if (activeCommand === child) activeCommand = undefined

      if (error !== null) reject(error)
      else resolve(result ?? {})
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true

      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM")
      }

      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL")
        }

        child.stdout.destroy()
        finish(new Error(`agent-browser timed out during ${label}`))
      }, KILL_AFTER_MS)
    }, CONTROL_TIMEOUT_MS)

    child.stdout.setEncoding("utf8").on("data", (data: string) => {
      output += data
    })
    child.once("error", (cause) => {
      finish(
        new Error(`could not run stock agent-browser: ${errorMessage(cause)}`),
      )
    })
    child.once("close", (code, signal) => {
      if (timedOut) {
        finish(new Error(`agent-browser timed out during ${label}`))

        return
      }

      const reply = tryParseJsonObject(output)

      if (code === 0 && reply !== undefined && reply["success"] === true) {
        const data = reply["data"]

        finish(null, isJsonObject(data) ? data : {})

        return
      }

      finish(
        new Error(
          `agent-browser did not confirm ${label}: ${controlErrorDetail(reply, code, signal)}`,
        ),
      )
    })
  })
}
