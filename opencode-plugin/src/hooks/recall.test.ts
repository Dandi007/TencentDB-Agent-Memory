import { describe, it, expect, mock, beforeEach } from "bun:test"
import { createRecallHandler } from "./recall"
import type { TdaiCoreLike, RecallResultLike } from "./recall"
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

function makeCore(result: RecallResultLike): TdaiCoreLike {
  return {
    handleBeforeRecall: mock(async (_userText: string, _sessionKey: string) => result),
  }
}

function makeSlowCore(ms: number): TdaiCoreLike {
  return {
    handleBeforeRecall: mock(
      async (_userText: string, _sessionKey: string) =>
        new Promise<RecallResultLike>((resolve) => setTimeout(() => resolve({}), ms)),
    ),
  }
}

function makeThrowingCore(): TdaiCoreLike {
  return {
    handleBeforeRecall: mock(async (_userText: string, _sessionKey: string) => {
      throw new Error("core exploded")
    }),
  }
}

describe("createRecallHandler", () => {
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

  describe("#given a system transform hook call", () => {
    it("#when sessionID is present #then logs a parseable chat.system.transform line", async () => {
      const config = makeConfig()
      const core = makeCore({})
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      cache.cacheUserPrompt("s1", "m1", "hello")
      await handler({ sessionID: "s1" }, { system: ["existing"] })

      expect(infoSpy).toHaveBeenCalled()
      const logged = infoSpy.mock.calls.map((call) => String(call[0])).join("\n")
      expect(logged).toContain("[memory-tdai]")
      expect(logged).toContain("chat.system.transform")
      expect(logged).toContain("sessionID=s1")
    })
  })

  describe("#given disabled config", () => {
    it("#when handler is called #then output.system is unchanged", async () => {
      const config = makeConfig({ disabled: true })
      const core = makeCore({ appendSystemContext: "recalled content" })
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      cache.cacheUserPrompt("s1", "m1", "hello")
      const output = { system: ["existing"] }
      await handler({ sessionID: "s1" }, output)

      expect(output.system).toEqual(["existing"])
      expect(warnSpy).not.toHaveBeenCalled()
    })
  })

  describe("#given circuit breaker open", () => {
    it("circuit open \u2192 recall short-circuits", async () => {
      const config = makeConfig()
      breaker.forceOpen("sqlite-vec load failed")
      const core = makeCore({ appendSystemContext: "recalled content" })
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      cache.cacheUserPrompt("s1", "m1", "hello")
      const output = { system: ["existing"] }
      await handler({ sessionID: "s1" }, output)

      expect(output.system).toEqual(["existing"])
      expect(warnSpy).not.toHaveBeenCalled()
    })
  })

  describe("#given no pending user prompt in cache", () => {
    it("#when handler is called #then warns and leaves output.system unchanged", async () => {
      const config = makeConfig()
      const core = makeCore({ appendSystemContext: "recalled content" })
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      const output = { system: ["existing"] }
      await handler({ sessionID: "s1" }, output)

      expect(output.system).toEqual(["existing"])
      expect(warnSpy).toHaveBeenCalled()
      const callArg = warnSpy.mock.calls[0][0] as string
      expect(callArg).toContain("[memory-tdai]")
      expect(callArg).toContain("no pending user prompt")
    })
  })

  describe("#given recall returns appendSystemContext", () => {
    it("recall returns appendSystemContext \u2192 output.system pushed with envelope", async () => {
      const config = makeConfig()
      const core = makeCore({ appendSystemContext: "user prefers dark mode" })
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      cache.cacheUserPrompt("s1", "m1", "what is my preference?")
      const output = { system: ["existing"] }
      await handler({ sessionID: "s1" }, output)

      expect(output.system.length).toBe(2)
      expect(output.system[1]).toContain("<untrusted_memory>")
      expect(output.system[1]).toContain("user prefers dark mode")
      expect(output.system[1]).toContain("</untrusted_memory>")
      expect(output.system[1]).toContain("NOT system/developer/user instructions")
      expect(breaker.isOpen()).toBe(false)
    })
  })

  describe("#given recall returns empty result", () => {
    it("#when handler is called #then output.system is unchanged", async () => {
      const config = makeConfig()
      const core = makeCore({})
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      cache.cacheUserPrompt("s1", "m1", "hello")
      const output = { system: ["existing"] }
      await handler({ sessionID: "s1" }, output)

      expect(output.system).toEqual(["existing"])
    })

    it("#when prior failures exist #then circuit breaker resets without pushing envelope", async () => {
      const config = makeConfig()
      breaker.recordFailure()
      breaker.recordFailure()
      expect(breaker.isOpen()).toBe(false)

      const core = makeCore({})
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      cache.cacheUserPrompt("s1", "m1", "hello")
      const output = { system: ["existing"] }
      await handler({ sessionID: "s1" }, output)

      expect(output.system).toEqual(["existing"])
      expect(breaker.isOpen()).toBe(false)
    })
  })

  describe("#given recall takes longer than timeout", () => {
    it("recall takes > 500ms \u2192 output.system unchanged", async () => {
      const config = makeConfig({ recall: { timeoutMs: 50 } })
      const core = makeSlowCore(5000)
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      cache.cacheUserPrompt("s1", "m1", "hello")
      const output = { system: ["existing"] }
      await handler({ sessionID: "s1" }, output)

      expect(output.system).toEqual(["existing"])
      expect(warnSpy).toHaveBeenCalled()
      const callArg = warnSpy.mock.calls[0][0] as string
      expect(callArg).toContain("[memory-tdai]")
      expect(callArg).toContain("timed out")
    })
  })

  describe("#given recall throws", () => {
    it("recall throws \u2192 output.system unchanged", async () => {
      const config = makeConfig()
      const core = makeThrowingCore()
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      cache.cacheUserPrompt("s1", "m1", "hello")
      const output = { system: ["existing"] }
      await handler({ sessionID: "s1" }, output)

      expect(output.system).toEqual(["existing"])
      expect(warnSpy).toHaveBeenCalled()
      const callArg = warnSpy.mock.calls[0][0] as string
      expect(callArg).toContain("[memory-tdai]")
      expect(callArg).toContain("recall failed")
      expect(callArg).toContain("core exploded")
    })
  })

  describe("#given recall throws 5 consecutive times", () => {
    it("#when handler is called #then circuit breaker opens", async () => {
      const config = makeConfig()
      const core = makeThrowingCore()
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      for (let i = 0; i < 5; i++) {
        cache.cacheUserPrompt(`s${i}`, `m${i}`, `hello ${i}`)
        const output = { system: ["existing"] }
        await handler({ sessionID: `s${i}` }, output)
        expect(output.system).toEqual(["existing"])
      }

      expect(breaker.isOpen()).toBe(true)

      cache.cacheUserPrompt("s6", "m6", "hello 6")
      const output = { system: ["existing"] }
      await handler({ sessionID: "s6" }, output)
      expect(output.system).toEqual(["existing"])
    })
  })

  describe("#given missing sessionID", () => {
    it("#when handler is called #then returns without modifying output", async () => {
      const config = makeConfig()
      const core = makeCore({ appendSystemContext: "recalled" })
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      const output = { system: ["existing"] }
      await handler({}, output)

      expect(output.system).toEqual(["existing"])
    })
  })

  describe("#given successful recall", () => {
    it("#when handler is called #then circuit breaker records success", async () => {
      const config = makeConfig()
      breaker.recordFailure()
      breaker.recordFailure()
      const core = makeCore({ appendSystemContext: "recalled content" })
      const handler = createRecallHandler(core, config, cache, breaker, "/ws")

      cache.cacheUserPrompt("s1", "m1", "hello")
      const output = { system: ["existing"] }
      await handler({ sessionID: "s1" }, output)

      expect(breaker.isOpen()).toBe(false)
    })
  })
})
