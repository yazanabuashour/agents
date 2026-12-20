import {
  CLEANUP_MARKER_PATTERN,
  ROUTE_MARKER_PATTERN,
  type CleanupStatus,
} from "../browser-protocol.ts"
import {
  isJsonArray,
  isJsonObject,
  isString,
  tryParseJsonObject,
  type JsonObject,
  type JsonValue,
} from "../json.ts"

const TASK_COMMAND_PATTERN =
  /^(?:[\w./-]+\/)?browser-task +(start|once|finish)(?: +(.*))?$/

export interface TaskCall {
  readonly action: string
  readonly args: string | undefined
}

export interface ShellEvent {
  readonly callId: string
  readonly command: string | undefined
  readonly output: string | undefined
}

function jsonBlocks(content: JsonValue | undefined): JsonObject[] {
  if (!isJsonArray(content)) return []

  const result: JsonObject[] = []

  for (const item of content) {
    if (isJsonObject(item)) result.push(item)
  }

  return result
}

function outputText(content: JsonValue | undefined): string {
  if (isString(content)) return content

  const parts: string[] = []

  for (const block of jsonBlocks(content)) {
    const text = block["text"]

    if (block["type"] === "text" && isString(text)) parts.push(text)
  }

  return parts.join("\n")
}

function extractCommand(input: JsonValue | undefined): string | undefined {
  if (!isJsonObject(input)) return undefined

  const command = input["command"]

  if (isString(command)) return command

  const cmd = input["cmd"]

  return isString(cmd) ? cmd : undefined
}

export function shellEvents(event: JsonObject): ShellEvent[] {
  const results: ShellEvent[] = []
  const message = event["message"]

  if (isJsonObject(message)) {
    const role = message["role"]
    const content = message["content"]

    if (role === "assistant") {
      for (const block of jsonBlocks(content)) {
        const blockType = block["type"]
        const blockName = block["name"]
        const callId = block["id"]

        if (
          isString(callId) &&
          ((blockType === "toolCall" && blockName === "bash") ||
            (blockType === "tool_use" && blockName === "Bash"))
        ) {
          const args = block["arguments"] ?? block["input"]

          results.push({
            callId,
            command: extractCommand(args),
            output: undefined,
          })
        }
      }
    } else if (role === "toolResult" && message["toolName"] === "bash") {
      const callId = message["toolCallId"]

      if (isString(callId)) {
        results.push({
          callId,
          command: undefined,
          output: outputText(content),
        })
      }
    } else if (role === "user") {
      for (const block of jsonBlocks(content)) {
        const callId = block["tool_use_id"]

        if (block["type"] === "tool_result" && isString(callId)) {
          results.push({
            callId,
            command: undefined,
            output: outputText(block["content"]),
          })
        }
      }
    }

    return results
  }

  const payload = event["payload"]

  if (event["type"] === "response_item" && isJsonObject(payload)) {
    const payloadType = payload["type"]
    const payloadName = payload["name"]
    const callId = payload["call_id"]

    if (!isString(callId)) return results

    if (
      payloadType === "function_call" &&
      (payloadName === "exec_command" || payloadName === "shell_command")
    ) {
      const rawArgs = payload["arguments"]
      const parsed = isString(rawArgs) ? tryParseJsonObject(rawArgs) : undefined

      results.push({
        callId,
        command: extractCommand(parsed),
        output: undefined,
      })
    } else if (payloadType === "function_call_output") {
      results.push({
        callId,
        command: undefined,
        output: outputText(payload["output"]),
      })
    }
  }

  return results
}

export function matchTaskCommand(command: string): TaskCall | undefined {
  const match = TASK_COMMAND_PATTERN.exec(command.trim())

  if (match === null || match[1] === undefined) return undefined

  return { action: match[1], args: match[2] }
}

export function recordTaskResult(
  call: TaskCall,
  output: string,
  shared: Set<string>,
  cleanup: Map<string, Set<CleanupStatus>>,
): void {
  if (
    !output.includes("browser-route/v1") &&
    !output.includes("browser-cleanup/v1")
  ) {
    return
  }

  const lines = output.split(/\r\n|\n|\r/)
  let scope = call.action === "finish" ? call.args : undefined

  if (call.action === "start" || call.action === "once") {
    for (const line of lines) {
      const match = ROUTE_MARKER_PATTERN.exec(line)

      if (match !== null && match[1] !== undefined) {
        shared.add(match[1])
        scope = match[1]
        break
      }
    }
  }

  if (scope === undefined) return

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]

    if (line === undefined) continue

    const match = CLEANUP_MARKER_PATTERN.exec(line)

    if (match !== null && match[1] === scope) {
      const status: CleanupStatus =
        match[2] === "verified" ? "verified" : "failed"

      const seen = cleanup.get(scope) ?? new Set<CleanupStatus>()

      seen.add(status)
      cleanup.set(scope, seen)
      break
    }
  }
}
