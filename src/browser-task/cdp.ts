import {
  errorMessage,
  isJsonArray,
  isJsonObject,
  isString,
  parseJson,
  tryParseJsonObject,
  type JsonObject,
} from "../json.ts"

const TRIPWIRE_MS = 2000

export const TARGET_ID_PATTERN = /^[A-Fa-f0-9]{32}$/

export interface TargetInfo {
  readonly targetId: string
  readonly type: string
  readonly openerId: string | undefined
}

export interface CdpClient {
  getTargets(): Promise<TargetInfo[]>
  createTarget(url: string): Promise<string>
  setDiscoverTargets(discover: boolean): Promise<void>
  closeTab(targetId: string): Promise<void>
}

export function validPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65_535
}

export function validEndpoint(port: number, url: string): boolean {
  return new RegExp(
    `^ws://127\\.0\\.0\\.1:${port}/devtools/browser/[a-f0-9-]+$`,
  ).test(url)
}

export async function generation(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
    signal: AbortSignal.timeout(TRIPWIRE_MS),
    redirect: "error",
  })

  if (!response.ok) {
    throw new Error(`shared browser CDP not ready (HTTP ${response.status})`)
  }

  const payload = parseJson(await response.text())

  const url = isJsonObject(payload)
    ? payload["webSocketDebuggerUrl"]
    : undefined

  if (!isString(url) || !validEndpoint(port, url)) {
    throw new Error("unexpected local CDP endpoint")
  }

  return url
}

function parseTargetInfos(result: JsonObject): TargetInfo[] {
  const rawTargets = result["targetInfos"]

  if (!isJsonArray(rawTargets)) throw new Error("CDP returned invalid targets")

  const targets: TargetInfo[] = []

  for (const item of rawTargets) {
    if (!isJsonObject(item)) continue

    const targetId = item["targetId"]
    const type = item["type"]
    const openerId = item["openerId"]

    if (!isString(targetId) || !isString(type)) continue

    targets.push({
      targetId,
      type,
      openerId: isString(openerId) ? openerId : undefined,
    })
  }

  return targets
}

function openSocket(url: string): Promise<WebSocket> {
  const socket = new WebSocket(url)

  return new Promise((resolve, reject) => {
    const settle = (error: Error | null) => {
      clearTimeout(timer)
      socket.removeEventListener("open", onOpen)
      socket.removeEventListener("error", onError)
      socket.removeEventListener("close", onClose)

      if (error !== null) reject(error)
      else resolve(socket)
    }

    const onOpen = () => settle(null)
    const onError = () => settle(new Error("CDP connection failed"))
    const onClose = () => settle(new Error("CDP connection closed"))

    const timer = setTimeout(() => {
      settle(new Error("CDP connection timed out"))
      socket.close()
    }, TRIPWIRE_MS)

    socket.addEventListener("open", onOpen)
    socket.addEventListener("error", onError)
    socket.addEventListener("close", onClose)
  })
}

type CdpSender = (method: string, params?: JsonObject) => Promise<JsonObject>

async function closeTarget(
  socket: WebSocket,
  send: CdpSender,
  getTargets: () => Promise<TargetInfo[]>,
  targetId: string,
): Promise<void> {
  let onMessage: ((event: MessageEvent) => void) | undefined
  let onClose: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const cleanup = () => {
    if (onMessage !== undefined) {
      socket.removeEventListener("message", onMessage)
      onMessage = undefined
    }

    if (onClose !== undefined) {
      socket.removeEventListener("close", onClose)
      onClose = undefined
    }

    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const destroyed = new Promise<boolean>((resolve) => {
    const done = (value: boolean) => {
      cleanup()
      resolve(value)
    }

    onMessage = (event: MessageEvent) => {
      if (!isString(event.data)) return

      const payload = tryParseJsonObject(event.data)

      if (payload === undefined) return

      const params = payload["params"]

      if (
        payload["method"] === "Target.targetDestroyed" &&
        isJsonObject(params) &&
        params["targetId"] === targetId
      ) {
        done(true)
      }
    }

    onClose = () => done(false)
    socket.addEventListener("message", onMessage)
    socket.addEventListener("close", onClose)
    timer = setTimeout(() => done(false), TRIPWIRE_MS)
  })

  try {
    // Chrome can acknowledge closeTarget before the page is gone.
    const result = await send("Target.closeTarget", { targetId })

    if (result["success"] === false || !(await destroyed)) {
      throw new Error("target destruction was not confirmed")
    }
  } catch (error) {
    cleanup()

    if (socket.readyState !== WebSocket.OPEN) throw error

    let targets: TargetInfo[]

    try {
      targets = await getTargets()
    } catch {
      throw error
    }

    if (targets.some((target) => target.targetId === targetId)) throw error
  }
}

export async function cdp<T>(
  url: string,
  action: (client: CdpClient) => Promise<T>,
): Promise<T> {
  const socket = await openSocket(url)
  let serial = 0

  const send: CdpSender = (method, params) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) {
        reject(new Error(`CDP disconnected during ${method}`))

        return
      }

      const id = ++serial

      const settle = (error: Error | null, result?: JsonObject) => {
        clearTimeout(timer)
        socket.removeEventListener("message", message)
        socket.removeEventListener("close", closed)

        if (error !== null) reject(error)
        else resolve(result ?? {})
      }

      const closed = () =>
        settle(new Error(`CDP disconnected during ${method}`))

      const message = (event: MessageEvent) => {
        if (!isString(event.data)) return

        const reply = tryParseJsonObject(event.data)

        if (reply === undefined || reply["id"] !== id) return

        if (reply["error"] !== undefined) {
          const cdpMessage = isJsonObject(reply["error"])
            ? reply["error"]["message"]
            : undefined

          const detail =
            isString(cdpMessage) && cdpMessage.trim() !== ""
              ? `: ${cdpMessage.trim()}`
              : ""

          settle(new Error(`CDP rejected ${method}${detail}`))

          return
        }

        const result = reply["result"]

        settle(null, isJsonObject(result) ? result : {})
      }

      const timer = setTimeout(
        () => settle(new Error(`CDP timed out during ${method}`)),
        TRIPWIRE_MS,
      )

      socket.addEventListener("message", message)
      socket.addEventListener("close", closed)

      const request =
        params === undefined ? { id, method } : { id, method, params }

      try {
        socket.send(JSON.stringify(request))
      } catch (cause) {
        settle(cause instanceof Error ? cause : new Error(errorMessage(cause)))
      }
    })

  const getTargets = async (): Promise<TargetInfo[]> =>
    parseTargetInfos(await send("Target.getTargets"))

  const createTarget = async (targetUrl: string): Promise<string> => {
    const result = await send("Target.createTarget", { url: targetUrl })
    const targetId = result["targetId"]

    if (!isString(targetId) || !TARGET_ID_PATTERN.test(targetId)) {
      throw new Error("CDP did not identify the new tab")
    }

    return targetId
  }

  const setDiscoverTargets = async (discover: boolean): Promise<void> => {
    await send("Target.setDiscoverTargets", { discover })
  }

  const closeTab = (targetId: string): Promise<void> =>
    closeTarget(socket, send, getTargets, targetId)

  try {
    return await action({
      getTargets,
      createTarget,
      setDiscoverTargets,
      closeTab,
    })
  } finally {
    socket.close()
  }
}
