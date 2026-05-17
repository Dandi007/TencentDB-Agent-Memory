import type { ResolvedConfig } from "../plugin-config"
import type { CircuitBreaker } from "../circuit-breaker"
import type { TurnCache } from "./turn-cache"
import { redactSecrets } from "../redaction"

const TAG = "[memory-tdai]"

// ---------------------------------------------------------------------------
// Minimal local interfaces for OpenCode event / client / message types.
// Structurally accurate against @opencode-ai/sdk@1.15.3 without importing
// the full SDK, keeping the hook testable without a real OpenCode process.
// ---------------------------------------------------------------------------

export interface OpenCodeEvent {
  type: string
  properties?: {
    sessionID?: string
    status?: {
      type: string
    }
  }
}

export interface OpenCodeMessagePart {
  type: string
  text?: string
}

export interface OpenCodeMessage {
  info: {
    role: string
    id: string
    parentID?: string
    time?: {
      created?: number
    }
  }
  parts: OpenCodeMessagePart[]
}

interface CapturableMessage {
  id: string
  role: string
  content: string
  timestamp?: number
}

export interface OpenCodeClientLike {
  session: {
    messages(params: { path: { id: string } }): Promise<{ data?: OpenCodeMessage[] }>
  }
}

// ---------------------------------------------------------------------------
// Minimal TdaiCore interface for capture (mirrors recall.ts pattern).
// ---------------------------------------------------------------------------

export interface CaptureCoreLike {
  handleTurnCommitted(turn: {
    userText: string
    assistantText: string
    messages: unknown[]
    sessionKey: string
    sessionId?: string
    startedAt?: number
    originalUserMessageCount?: number
  }): Promise<unknown>
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractText(parts: OpenCodeMessagePart[]): string {
  return parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n")
}

function toCapturableMessages(messages: OpenCodeMessage[]): CapturableMessage[] {
  return messages.map((message) => ({
    id: message.info.id,
    role: message.info.role,
    content: extractText(message.parts),
    ...(message.info.time?.created === undefined ? {} : { timestamp: message.info.time.created }),
  }))
}

function startedAtForAssistant(messages: OpenCodeMessage[], assistant: OpenCodeMessage): number | undefined {
  const userCreated = messages.find((message) => message.info.id === assistant.info.parentID)?.info.time?.created
  if (userCreated === undefined) return undefined
  return Math.max(0, userCreated - 1)
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createCaptureHandler(
  core: CaptureCoreLike,
  config: ResolvedConfig,
  cache: TurnCache,
  circuitBreaker: CircuitBreaker,
  workspaceRoot: string,
) {
  const seen = new Set<string>()

  return async (event: OpenCodeEvent, client: OpenCodeClientLike): Promise<void> => {
    // Ignore non-session.status events and non-idle status.
    if (event.type !== "session.status") return
    if (event.properties?.status?.type !== "idle") return

    // Short-circuit on disabled config or open circuit breaker.
    if (config.disabled || circuitBreaker.isOpen()) return

    const sessionID = event.properties?.sessionID
    if (!sessionID) return

    console.info(`${TAG} session.status idle sessionID=${sessionID}`)

    // Read session messages from the OpenCode client.
    let messages: OpenCodeMessage[]
    try {
      const res = await client.session.messages({ path: { id: sessionID } })
      messages = res.data ?? []
    } catch (err) {
      console.warn(`${TAG} capture failed to read messages sessionID=${sessionID} error=${String(err)}`)
      return
    }

    // Find the last assistant message.
    const lastAssistant = [...messages].reverse().find((m) => m.info.role === "assistant")
    if (!lastAssistant) {
      console.warn(`${TAG} capture skipped sessionID=${sessionID} reason=no assistant message found`)
      return
    }

    const assistantMessageID = lastAssistant.info.id
    const dedupKey = `${sessionID}:${assistantMessageID}`

    // Dedup: second idle for the same sessionID + assistantMessageID is skipped.
    if (seen.has(dedupKey)) return
    seen.add(dedupKey)

    // Consume pending user prompt from TurnCache.
    const pending = cache.getPending(sessionID)
    if (!pending) {
      console.warn(`${TAG} capture skipped sessionID=${sessionID} reason=no pending user prompt in cache`)
      return
    }
    cache.clearPending(sessionID)

    // Extract and redact text.
    const assistantText = extractText(lastAssistant.parts)
    const denyList = config.redaction.denyList
    const redactedUserText = redactSecrets(pending.text, denyList)
    const redactedAssistantText = redactSecrets(assistantText, denyList)

    const sessionKey = `${workspaceRoot}:${sessionID}`

    // Fire-and-forget: schedule core.handleTurnCommitted without awaiting it.
    const promise = core.handleTurnCommitted({
      userText: redactedUserText,
      assistantText: redactedAssistantText,
      messages: toCapturableMessages(messages),
      sessionKey,
      sessionId: sessionID,
      startedAt: startedAtForAssistant(messages, lastAssistant),
    })

    promise.then(
      () => {
        circuitBreaker.recordSuccess()
      },
      (err: unknown) => {
        console.warn(`${TAG} capture rejected sessionID=${sessionID} error=${String(err)}`)
        circuitBreaker.recordFailure()
      },
    )
  }
}
