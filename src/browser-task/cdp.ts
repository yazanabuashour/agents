import {
  isJsonArray,
  isJsonObject,
  isString,
  parseJson,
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

  if (!response.ok) throw new Error("shared browser CDP not ready")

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
    socket.addEventListener("open", () => resolve(socket), { once: true })
    socket.addEventListener(
      "error",
      () => reject(new Error("CDP connection failed")),
      { once: true },
    )
    socket.addEventListener(
      "close",
      () => reject(new Error("CDP connection closed")),
      { once: true },
    )
    setTimeout(() => {
      if (socket.readyState === WebSocket.CONNECTING) {
        socket.close()
        reject(new Error("CDP connection timed out"))
      }
    }, TRIPWIRE_MS).unref()
  })
}

export async function cdp<T>(
  url: string,
  action: (client: CdpClient) => Promise<T>,
): Promise<T> {
  const socket = await openSocket(url)
  let serial = 0

  const send = (method: string, params?: JsonObject): Promise<JsonObject> =>
    new Promise((resolve, reject) => {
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

        const reply = parseJson(event.data)

        if (!isJsonObject(reply) || reply["id"] !== id) return

        if (reply["error"] !== undefined) {
          settle(new Error(`CDP rejected ${method}`))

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

      socket.send(JSON.stringify(request))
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

  const closeTab = async (targetId: string): Promise<void> => {
    let onMessage: ((event: MessageEvent) => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    const destroyed = new Promise<boolean>((resolve) => {
      onMessage = (event: MessageEvent) => {
        if (!isString(event.data)) return

        const payload = parseJson(event.data)

        if (!isJsonObject(payload)) return

        const params = payload["params"]

        if (
          payload["method"] === "Target.targetDestroyed" &&
          isJsonObject(params) &&
          params["targetId"] === targetId
        ) {
          resolve(true)
        }
      }

      socket.addEventListener("message", onMessage)
      timer = setTimeout(() => resolve(false), TRIPWIRE_MS)
    })

    try {
      // Chrome can acknowledge closeTarget before the page is gone.
      await send("Target.closeTarget", { targetId })

      if (!(await destroyed)) {
        throw new Error("target destruction was not confirmed")
      }
    } catch (error) {
      const targets = await getTargets()

      if (targets.some((target) => target.targetId === targetId)) throw error
    } finally {
      if (onMessage !== undefined) {
        socket.removeEventListener("message", onMessage)
      }

      if (timer !== undefined) clearTimeout(timer)
    }
  }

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
