import { describe, it, expect, mock, beforeEach } from "bun:test"
import { createCaptureHandler } from "./capture"
import type { CaptureCoreLike, OpenCodeEvent, OpenCodeClientLike, OpenCodeMessage } from "./capture"
import type { ResolvedConfig } from "../plugin-config"
import { CircuitBreaker } from "../circuit-breaker"
import { TurnCache } from "./turn-cache"

function makeConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    dataDir: "/tmp/test-memory",
    disabled: false,
    llm: { model: "openai/gpt-5.4-mini-fast", timeoutMs: 120000 },
    recall: { timeoutMs: 500 },
    sessionScope: "session",
    telemetry: false,
    memory: {},
    redaction: { denyList: [] },
    ...overrides,
  }
}

function makeCore(): CaptureCoreLike & { handleTurnCommitted: ReturnType<typeof mock> } {
  return {
    handleTurnCommitted: mock(async (_turn: unknown) => ({})),
  }
}

function makeThrowingCore(): CaptureCoreLike & { handleTurnCommitted: ReturnType<typeof mock> } {
  return {
    handleTurnCommitted: mock(async (_turn: unknown) => {
      throw new Error("core exploded")
    }),
  }
}

function makeSlowCore(ms: number): CaptureCoreLike & { handleTurnCommitted: ReturnType<typeof mock> } {
  return {
    handleTurnCommitted: mock(
      async (_turn: unknown) =>
        new Promise<unknown>((resolve) => setTimeout(() => resolve({}), ms)),
    ),
  }
}

function makeIdleEvent(sessionID: string): OpenCodeEvent {
  return {
    type: "session.status",
    properties: {
      sessionID,
      status: { type: "idle" },
    },
  }
}

function makeAssistantMessage(id: string, text: string, created?: number, parentID?: string): OpenCodeMessage {
  return {
    info: {
      role: "assistant",
      id,
      ...(created === undefined ? {} : { time: { created } }),
      ...(parentID === undefined ? {} : { parentID }),
    },
    parts: [{ type: "text", text }],
  } as OpenCodeMessage
}

function makeUserMessage(id: string, text: string, created?: number): OpenCodeMessage {
  return {
    info: { role: "user", id, ...(created === undefined ? {} : { time: { created } }) },
    parts: [{ type: "text", text }],
  } as OpenCodeMessage
}

function makeClient(messages: OpenCodeMessage[]): OpenCodeClientLike {
  return {
    session: {
      messages: mock(async (_params: { path: { id: string } }) => ({ data: messages })),
    },
  }
}

function makeFailingClient(): OpenCodeClientLike {
  return {
    session: {
      messages: mock(async (_params: { path: { id: string } }) => {
        throw new Error("network error")
      }),
    },
  }
}

describe("createCaptureHandler", () => {
  let cache: TurnCache
  let breaker: CircuitBreaker
  let warnSpy: ReturnType<typeof mock>
  let infoSpy: ReturnType<typeof mock>

  beforeEach(() => {
    cache = new TurnCache()
    breaker = new CircuitBreaker()
    warnSpy = mock((_msg: string) => {})
    infoSpy = mock((_msg: string) => {})
    console.warn = warnSpy as unknown as typeof console.warn
    console.info = infoSpy as unknown as typeof console.info
  })

  describe("#given idle session status", () => {
    it("#when handler is called #then logs a parseable session.status idle line", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([makeUserMessage("u1", "hello"), makeAssistantMessage("a1", "hi")])

      cache.cacheUserPrompt("s1", "u1", "hello")
      await handler(makeIdleEvent("s1"), client)

      expect(infoSpy).toHaveBeenCalled()
      const logged = infoSpy.mock.calls.map((call) => String(call[0])).join("\n")
      expect(logged).toContain("[memory-tdai]")
      expect(logged).toContain("session.status idle")
      expect(logged).toContain("sessionID=s1")
    })
  })

  describe("#given non-session.status event", () => {
    it("#when handler is called #then returns without calling core", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([])

      await handler({ type: "chat.message" }, client)

      expect(core.handleTurnCommitted).not.toHaveBeenCalled()
    })
  })

  describe("#given session.status event with non-idle status", () => {
    it("#when handler is called #then returns without calling core", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([])

      await handler(
        {
          type: "session.status",
          properties: { sessionID: "s1", status: { type: "busy" } },
        },
        client,
      )

      expect(core.handleTurnCommitted).not.toHaveBeenCalled()
    })
  })

  describe("#given disabled config", () => {
    it("#when handler is called #then returns without calling core", async () => {
      const config = makeConfig({ disabled: true })
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([])

      cache.cacheUserPrompt("s1", "m1", "hello")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).not.toHaveBeenCalled()
    })
  })

  describe("#given circuit breaker open", () => {
    it("circuit open \u2192 capture short-circuits", async () => {
      const config = makeConfig()
      breaker.forceOpen("sqlite-vec load failed")
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([])

      cache.cacheUserPrompt("s1", "m1", "hello")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).not.toHaveBeenCalled()
    })
  })

  describe("#given client.session.messages throws", () => {
    it("#when handler is called #then warns and returns without calling core", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeFailingClient()

      cache.cacheUserPrompt("s1", "m1", "hello")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).not.toHaveBeenCalled()
      expect(warnSpy).toHaveBeenCalled()
      const callArg = warnSpy.mock.calls[0][0] as string
      expect(callArg).toContain("[memory-tdai]")
      expect(callArg).toContain("failed to read messages")
    })
  })

  describe("#given no assistant message in session", () => {
    it("#when handler is called #then warns and returns without calling core", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([makeUserMessage("u1", "hello")])

      cache.cacheUserPrompt("s1", "m1", "hello")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).not.toHaveBeenCalled()
      expect(warnSpy).toHaveBeenCalled()
      const callArg = warnSpy.mock.calls[0][0] as string
      expect(callArg).toContain("[memory-tdai]")
      expect(callArg).toContain("no assistant message found")
    })
  })

  describe("#given no pending user prompt in cache", () => {
    it("#when handler is called #then warns and returns without calling core", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([makeAssistantMessage("a1", "response")])

      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).not.toHaveBeenCalled()
      expect(warnSpy).toHaveBeenCalled()
      const callArg = warnSpy.mock.calls[0][0] as string
      expect(callArg).toContain("[memory-tdai]")
      expect(callArg).toContain("no pending user prompt")
    })
  })

  describe("#given session.idle with pending prompt", () => {
    it("session.idle with pending prompt \u2192 captures correctly", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([
        makeUserMessage("u1", "what is the weather?"),
        makeAssistantMessage("a1", "it is sunny"),
      ])

      cache.cacheUserPrompt("s1", "m1", "what is the weather?")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)
      const turn = core.handleTurnCommitted.mock.calls[0][0] as Record<string, unknown>
      expect(turn.userText).toBe("what is the weather?")
      expect(turn.assistantText).toBe("it is sunny")
      expect(turn.sessionKey).toBe("/ws:s1")
      expect(turn.sessionId).toBe("s1")
      expect(turn.originalUserMessageCount).toBeUndefined()
      expect(turn.startedAt).toBeUndefined()
    })

    it("#when handler calls core #then messages use L0-compatible flat shape", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([
        makeUserMessage("u1", "what is the weather?"),
        makeAssistantMessage("a1", "it is sunny"),
      ])

      cache.cacheUserPrompt("s1", "m1", "what is the weather?")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)
      const turn = core.handleTurnCommitted.mock.calls[0][0] as { messages: Array<Record<string, unknown>> }
      expect(turn.messages).toEqual([
        { id: "u1", role: "user", content: "what is the weather?" },
        { id: "a1", role: "assistant", content: "it is sunny" },
      ])
    })

    it("#when handler calls core #then flat messages preserve OpenCode timestamps", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([
        makeUserMessage("u1", "what is the weather?", 1000),
        makeAssistantMessage("a1", "it is sunny", 2000),
      ])

      cache.cacheUserPrompt("s1", "m1", "what is the weather?")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)
      const turn = core.handleTurnCommitted.mock.calls[0][0] as { messages: Array<Record<string, unknown>> }
      expect(turn.messages).toEqual([
        { id: "u1", role: "user", content: "what is the weather?", timestamp: 1000 },
        { id: "a1", role: "assistant", content: "it is sunny", timestamp: 2000 },
      ])
    })

    it("#when session has prior history #then startedAt is before current turn user timestamp", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([
        makeUserMessage("old-u", "old question", 100),
        makeAssistantMessage("old-a", "old answer", 200, "old-u"),
        makeUserMessage("u1", "what is the weather?", 1000),
        makeAssistantMessage("a1", "it is sunny", 2000, "u1"),
      ])

      cache.cacheUserPrompt("s1", "u1", "what is the weather?")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)
      const turn = core.handleTurnCommitted.mock.calls[0][0] as Record<string, unknown>
      expect(turn.startedAt).toBe(999)
    })
  })

  describe("#given second idle for same assistantMessageID", () => {
    it("second idle for same assistantMessageID is skipped", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([makeAssistantMessage("a1", "response")])

      cache.cacheUserPrompt("s1", "m1", "hello")
      await handler(makeIdleEvent("s1"), client)
      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)

      cache.cacheUserPrompt("s1", "m2", "hello again")
      await handler(makeIdleEvent("s1"), client)
      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)
    })
  })

  describe("#given user text containing sk- key", () => {
    it("user text containing sk- key is redacted", async () => {
      const config = makeConfig({
        redaction: {
          denyList: [/sk-[a-zA-Z0-9]{20,}/g],
        },
      })
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([makeAssistantMessage("a1", "ok")])

      cache.cacheUserPrompt("s1", "m1", "my key is sk-abc123def456ghi789jkl")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)
      const turn = core.handleTurnCommitted.mock.calls[0][0] as Record<string, unknown>
      expect(turn.userText).toContain("[REDACTED]")
      expect(turn.userText).not.toContain("sk-abc123")
    })
  })

  describe("#given assistant text containing sk- key", () => {
    it("#when handler is called #then assistant text is redacted", async () => {
      const config = makeConfig({
        redaction: {
          denyList: [/sk-[a-zA-Z0-9]{20,}/g],
        },
      })
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([makeAssistantMessage("a1", "here is sk-abc123def456ghi789jkl for you")])

      cache.cacheUserPrompt("s1", "m1", "give me a key")
      await handler(makeIdleEvent("s1"), client)

      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)
      const turn = core.handleTurnCommitted.mock.calls[0][0] as Record<string, unknown>
      expect(turn.assistantText).toContain("[REDACTED]")
      expect(turn.assistantText).not.toContain("sk-abc123")
    })
  })

  describe("#given core.handleTurnCommitted rejects", () => {
    it("#when handler is called #then warns and records failure", async () => {
      const config = makeConfig()
      const core = makeThrowingCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([makeAssistantMessage("a1", "response")])

      cache.cacheUserPrompt("s1", "m1", "hello")
      await handler(makeIdleEvent("s1"), client)

      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(warnSpy).toHaveBeenCalled()
      const warnCalls = warnSpy.mock.calls.map((c: unknown[]) => c[0] as string)
      const rejectionCall = warnCalls.find((c: string) => c.includes("capture rejected"))
      expect(rejectionCall).toBeDefined()
      expect(rejectionCall).toContain("core exploded")
      expect(breaker.isOpen()).toBe(false)
    })
  })

  describe("#given core.handleTurnCommitted resolves", () => {
    it("#when handler is called #then circuit breaker records success", async () => {
      const config = makeConfig()
      breaker.recordFailure()
      breaker.recordFailure()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([makeAssistantMessage("a1", "response")])

      cache.cacheUserPrompt("s1", "m1", "hello")
      await handler(makeIdleEvent("s1"), client)

      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(breaker.isOpen()).toBe(false)
    })
  })

  describe("#given missing sessionID", () => {
    it("#when handler is called #then returns without calling core", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([])

      await handler(
        { type: "session.status", properties: { status: { type: "idle" } } },
        client,
      )

      expect(core.handleTurnCommitted).not.toHaveBeenCalled()
    })
  })

  describe("#given different sessions with same assistantMessageID", () => {
    it("#when handler is called #then both sessions capture independently", async () => {
      const config = makeConfig()
      const core = makeCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")

      const client1 = makeClient([makeAssistantMessage("a1", "response for s1")])
      const client2 = makeClient([makeAssistantMessage("a1", "response for s2")])

      cache.cacheUserPrompt("s1", "m1", "hello from s1")
      await handler(makeIdleEvent("s1"), client1)
      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)

      cache.cacheUserPrompt("s2", "m2", "hello from s2")
      await handler(makeIdleEvent("s2"), client2)
      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(2)
    })
  })

  describe("#given core.handleTurnCommitted is not awaited", () => {
    it("#when handler is called #then handler returns before core resolves", async () => {
      const config = makeConfig()
      const core = makeSlowCore(5000)
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")
      const client = makeClient([makeAssistantMessage("a1", "response")])

      cache.cacheUserPrompt("s1", "m1", "hello")

      const start = Date.now()
      await handler(makeIdleEvent("s1"), client)
      const elapsed = Date.now() - start

      expect(elapsed).toBeLessThan(1000)
      expect(core.handleTurnCommitted).toHaveBeenCalledTimes(1)
    })
  })

  describe("#given 5 consecutive rejections", () => {
    it("#when handler is called #then circuit breaker opens", async () => {
      const config = makeConfig()
      const core = makeThrowingCore()
      const handler = createCaptureHandler(core, config, cache, breaker, "/ws")

      for (let i = 0; i < 5; i++) {
        const sid = `s${i}`
        const client = makeClient([makeAssistantMessage(`a${i}`, `response ${i}`)])
        cache.cacheUserPrompt(sid, `m${i}`, `hello ${i}`)
        await handler(makeIdleEvent(sid), client)
      }

      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(breaker.isOpen()).toBe(true)

      const client6 = makeClient([makeAssistantMessage("a6", "response 6")])
      cache.cacheUserPrompt("s6", "m6", "hello 6")
      const core2 = makeCore()
      const handler2 = createCaptureHandler(core2, config, cache, breaker, "/ws")
      await handler2(makeIdleEvent("s6"), client6)

      expect(core2.handleTurnCommitted).not.toHaveBeenCalled()
    })
  })
})
