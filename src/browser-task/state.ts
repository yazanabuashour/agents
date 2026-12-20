import * as NodeChildProcess from "node:child_process"
import * as NodeCrypto from "node:crypto"
import * as NodeFSP from "node:fs/promises"
import * as NodePath from "node:path"
import * as NodeProcess from "node:process"

import { TASK_ID_PATTERN } from "../browser-protocol.ts"
import {
  errorCode,
  errorMessage,
  isBoolean,
  isJsonArray,
  isJsonObject,
  isNumber,
  isString,
  parseJson,
} from "../json.ts"
import { TARGET_ID_PATTERN, validEndpoint, validPort } from "./cdp.ts"

export interface TaskState {
  readonly id: string
  readonly port: number
  readonly url: string
  targets: string[]
  creating: boolean
}

export function runtimeDirectory(): string {
  const runtimeDir = NodeProcess.env["XDG_RUNTIME_DIR"]

  if (!runtimeDir) throw new Error("XDG_RUNTIME_DIR is required")

  return NodePath.join(runtimeDir, "browser-task")
}

function stateFile(id: string): string {
  return NodePath.join(runtimeDirectory(), `${id}.json`)
}

export async function saveState(state: TaskState): Promise<void> {
  const pending = `${stateFile(state.id)}.${NodeCrypto.randomUUID()}`

  await NodeFSP.writeFile(pending, JSON.stringify(state), {
    mode: 0o600,
    flag: "wx",
  })

  try {
    await NodeFSP.rename(pending, stateFile(state.id))
  } finally {
    await NodeFSP.rm(pending, { force: true })
  }
}

export async function removeState(id: string): Promise<void> {
  await NodeFSP.rm(stateFile(id), { force: true })
}

export async function readState(id: string): Promise<TaskState> {
  if (!TASK_ID_PATTERN.test(id)) throw new Error("expected a browser-task ID")

  const raw = parseJson(await NodeFSP.readFile(stateFile(id), "utf8"))

  if (!isJsonObject(raw)) {
    throw new Error("invalid browser-task ownership record")
  }

  const recordId = raw["id"]
  const port = raw["port"]
  const url = raw["url"]
  const creating = raw["creating"]
  const rawTargets = raw["targets"]

  if (
    recordId !== id ||
    !isNumber(port) ||
    !validPort(port) ||
    !isString(url) ||
    !validEndpoint(port, url) ||
    !isBoolean(creating) ||
    !isJsonArray(rawTargets)
  ) {
    throw new Error("invalid browser-task ownership record")
  }

  const targets: string[] = []

  for (const target of rawTargets) {
    if (!isString(target) || !TARGET_ID_PATTERN.test(target)) {
      throw new Error("invalid browser-task ownership record")
    }

    targets.push(target)
  }

  return { id: recordId, port, url, targets, creating }
}

export async function listPendingTaskIds(): Promise<string[]> {
  let entries: string[]

  try {
    entries = await NodeFSP.readdir(runtimeDirectory())
  } catch (cause) {
    if (errorCode(cause) === "ENOENT") return []

    throw cause
  }

  const ids: string[] = []

  for (const name of entries) {
    if (name.endsWith(".json") && TASK_ID_PATTERN.test(name.slice(0, -5))) {
      ids.push(name.slice(0, -5))
    }
  }

  return ids
}

async function cleanupLock(id: string, lockPath: string): Promise<void> {
  try {
    await NodeFSP.access(stateFile(id))
  } catch (cause) {
    if (errorCode(cause) !== "ENOENT") throw cause

    await NodeFSP.rm(lockPath, { force: true })
  }
}

export async function locked<T>(
  id: string,
  guard: () => void,
  operation: () => Promise<T>,
): Promise<T> {
  guard()
  const path = `${stateFile(id)}.lock`
  const lock = await NodeFSP.open(path, "a", 0o600)

  try {
    // flock locks the inherited open file description, which this process keeps open.
    await new Promise<void>((resolve, reject) => {
      const child = NodeChildProcess.spawn(
        "flock",
        ["--nonblock", "--conflict-exit-code", "75", "3"],
        { stdio: ["ignore", "ignore", "inherit", lock.fd] },
      )

      child.once("error", (cause) =>
        reject(new Error(`could not run flock: ${errorMessage(cause)}`)),
      )
      child.once("close", (code, signal) => {
        if (code === 0) resolve()
        else {
          reject(
            new Error(
              code === 75
                ? "another command is running for this task"
                : signal !== null
                  ? `could not lock task (terminated by ${signal})`
                  : `could not lock task (exit code ${code ?? "unknown"})`,
            ),
          )
        }
      })
    })

    try {
      guard()

      return await operation()
    } finally {
      await cleanupLock(id, path)
    }
  } finally {
    await lock.close()
  }
}
