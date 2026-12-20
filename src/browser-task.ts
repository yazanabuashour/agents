import * as NodeCrypto from "node:crypto"
import * as NodeFSP from "node:fs/promises"
import * as NodeProcess from "node:process"

import {
  TASK_ID_PATTERN,
  formatCleanupMarker,
  formatRouteMarker,
} from "./browser-protocol.ts"
import {
  browserCommand,
  browserJson,
  exitCodeForSignal,
  guard,
  isInterrupted,
  readConfiguredPort,
  validatePageArgs,
} from "./browser-task/agent-browser.ts"
import {
  cdp,
  generation,
  type CdpClient,
  type TargetInfo,
} from "./browser-task/cdp.ts"
import {
  listPendingTaskIds,
  locked,
  readState,
  removeState,
  runtimeDirectory,
  saveState,
  type TaskState,
} from "./browser-task/state.ts"
import { errorMessage } from "./json.ts"

const help = `Usage: browser-task start             Print a new shared-browser task ID
       browser-task do ID COMMAND...  Run one stock page command in that task
       browser-task tabs ID           List owned target IDs only
       browser-task tab ID TARGET     Switch to an owned target ID
       browser-task new ID            Open and select another owned tab
       browser-task finish ID         Close owned tabs and disconnect
       browser-task once COMMAND...   Run one command and clean up even on failure
       browser-task pending           List unfinished task IDs without closing anything`

async function owned(
  state: TaskState,
  client: CdpClient,
): Promise<TargetInfo[]> {
  const targetInfos = await client.getTargets()
  const known = new Set(state.targets)

  for (let size = -1; size !== known.size;) {
    size = known.size

    for (const { type, targetId, openerId } of targetInfos) {
      if (type === "page" && openerId !== undefined && known.has(openerId)) {
        known.add(targetId)
      }
    }
  }

  if (known.size !== state.targets.length) {
    state.targets = [...known]
    await saveState(state)
  }

  return targetInfos.filter(
    ({ type, targetId }) => type === "page" && known.has(targetId),
  )
}

async function createTab(state: TaskState, client: CdpClient): Promise<string> {
  if (state.creating) {
    throw new Error("previous tab creation is unresolved for this task")
  }

  await saveState({ ...state, creating: true })
  state.creating = true
  const targetId = await client.createTarget("about:blank")

  try {
    await saveState({
      ...state,
      targets: [...state.targets, targetId],
      creating: false,
    })
  } catch (error) {
    try {
      await client.setDiscoverTargets(true)
      await client.closeTab(targetId)
      state.creating = false
      await saveState(state)
    } catch (rollback) {
      console.error(
        `Could not settle the ownership record for ${targetId}: ${errorMessage(rollback)}`,
      )
    }

    throw error
  }

  state.targets.push(targetId)
  state.creating = false

  return targetId
}

async function finish(state: TaskState): Promise<number> {
  try {
    if ((await generation(state.port)) === state.url) {
      await cdp(state.url, async (client) => {
        await client.setDiscoverTargets(true)
        const targets = await owned(state, client)

        for (const { targetId } of targets.toReversed()) {
          await client.closeTab(targetId)
        }

        if ((await owned(state, client)).length > 0) {
          throw new Error("owned pages are still open")
        }

        if (state.creating) {
          throw new Error(
            "tab creation was not confirmed on this browser instance",
          )
        }
      })
    }

    await browserJson(state, ["close"], true)
    await removeState(state.id)
    console.error(formatCleanupMarker(state.id, "verified"))

    return 0
  } catch (error) {
    console.error(formatCleanupMarker(state.id, "failed"))
    console.error(
      `Browser cleanup was not verified: ${errorMessage(error)}. Keep the task ID and retry finish.`,
    )

    return 1
  }
}

async function start(state: TaskState): Promise<TaskState> {
  try {
    const targetId = await cdp(state.url, (client) => createTab(state, client))
    // Switch before enabling strict pinning so the CLI does not allocate a second tab.
    const bound = await browserJson(state, ["--no-pin-tab", "tab", targetId])

    if (bound["targetId"] !== targetId) {
      throw new Error("CLI bound to a different tab")
    }

    console.error(formatRouteMarker(state.id))

    return state
  } catch (error) {
    await finish(state)
    throw error
  }
}

async function run(state: TaskState, args: readonly string[]): Promise<number> {
  validatePageArgs(args)

  if ((await generation(state.port)) !== state.url) {
    throw new Error(
      "shared browser restarted; finish this task and start a new one",
    )
  }

  const info = await browserJson(state, ["session", "info"])

  if (info["active"] !== true) {
    throw new Error("CLI session ended; select an owned tab or finish the task")
  }

  try {
    return await browserCommand(state, ["--pin-tab", ...args])
  } finally {
    try {
      await cdp(state.url, (client) => owned(state, client))
    } catch (cause) {
      console.error(
        `Could not verify tab ownership during ${state.id}: ${errorMessage(cause)}; finish will check again.`,
      )
    }
  }
}

async function newTask(commandArgs?: readonly string[]): Promise<number> {
  if (commandArgs !== undefined) validatePageArgs(commandArgs)

  const port = await readConfiguredPort()
  const url = await generation(port)

  await NodeFSP.mkdir(runtimeDirectory(), { mode: 0o700, recursive: true })

  const state: TaskState = {
    id: `bt-${NodeCrypto.randomUUID().replaceAll("-", "")}`,
    port,
    url,
    targets: [],
    creating: false,
  }

  return locked(state.id, guard, async () => {
    await start(state)

    if (commandArgs === undefined) {
      if (isInterrupted()) return finish(state)

      console.log(state.id)

      return 0
    }

    let status = 1
    let cleanup: number

    try {
      status = await run(state, commandArgs)
    } finally {
      cleanup = await finish(state)
    }

    return status || cleanup
  })
}

async function runTask(
  state: TaskState,
  action: string,
  args: readonly string[],
): Promise<number> {
  if (action === "do") return run(state, args)

  if (action === "finish" && args.length === 0) return finish(state)

  if (action === "tabs" && args.length === 0) {
    const tabs = await cdp(state.url, (client) => owned(state, client))

    for (const { targetId } of tabs) console.log(targetId)

    return 0
  }

  if (
    (action === "new" && args.length === 0) ||
    (action === "tab" && args.length === 1)
  ) {
    const target = await cdp(state.url, async (client) => {
      if (action === "new") return createTab(state, client)

      const requested = args[0]

      if (
        requested === undefined ||
        !(await owned(state, client)).some(
          ({ targetId }) => targetId === requested,
        )
      ) {
        throw new Error("target is not owned by this task")
      }

      return requested
    })

    const bound = await browserJson(state, ["--no-pin-tab", "tab", target])

    if (bound["targetId"] !== target) {
      throw new Error("CLI bound to a different tab")
    }

    return 0
  }

  throw new Error(help)
}

async function main(argv: readonly string[]): Promise<number> {
  const [action, id, ...args] = argv

  if (action === "--help" || action === undefined) {
    console.log(help)

    return 0
  }

  if (action === "start" && id === undefined) return newTask()

  if (action === "once") {
    return newTask(id === undefined ? [] : [id, ...args])
  }

  if (action === "pending" && id === undefined) {
    for (const taskId of await listPendingTaskIds()) console.log(taskId)

    return 0
  }

  if (id === undefined || !TASK_ID_PATTERN.test(id)) {
    throw new Error("expected a browser-task ID")
  }

  return locked(id, guard, async () =>
    runTask(await readState(id), action, args),
  )
}

try {
  const code = await main(NodeProcess.argv.slice(2))

  process.exitCode = exitCodeForSignal(code)
} catch (cause) {
  console.error(`browser-task: ${errorMessage(cause)}`)
  process.exitCode = exitCodeForSignal(1)
}
