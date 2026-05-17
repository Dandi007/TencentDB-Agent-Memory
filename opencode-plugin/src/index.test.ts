import { describe, it, expect, mock, beforeEach, afterEach } from "bun:test"
import type { PluginInput } from "@opencode-ai/plugin"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer, server, serverWithLoader, type ParentModules } from "./index.js"

const parseConfigMock = mock((_raw: Record<string, unknown> | undefined) => {
  return {
    capture: { enabled: true, excludeAgents: [], l0l1RetentionDays: 0, allowAggressiveCleanup: false },
    extraction: { enabled: true, enableDedup: true, maxMemoriesPerSession: 20 },
    persona: { triggerEveryN: 50, maxScenes: 15, backupCount: 3, sceneBackupCount: 10 },
    pipeline: {
      everyNConversations: 5, enableWarmup: true, l1IdleTimeoutSeconds: 600,
      l2DelayAfterL1Seconds: 90, l2MinIntervalSeconds: 900, l2MaxIntervalSeconds: 3600,
      sessionActiveWindowHours: 24,
    },
    recall: { enabled: true, maxResults: 5, scoreThreshold: 0.3, strategy: "hybrid" as const, timeoutMs: 5000 },
    embedding: {
      enabled: false, provider: "none", baseUrl: "", apiKey: "", model: "", dimensions: 0,
      conflictRecallTopK: 5, maxInputChars: 5000, timeoutMs: 10000,
    },
    storeBackend: "sqlite" as const,
    tcvdb: { url: "", username: "root", apiKey: "", database: "", alias: "", embeddingModel: "bge-large-zh", timeout: 10000 },
    bm25: { enabled: true, language: "zh" as const },
    memoryCleanup: { enabled: false, cleanTime: "03:00" },
    report: { enabled: false, type: "local" },
    llm: { enabled: false, baseUrl: "https://api.openai.com/v1", apiKey: "", model: "gpt-4o", maxTokens: 4096, timeoutMs: 120000 },
    offload: {
      enabled: false, mode: "local" as const, temperature: 0.2, forceTriggerThreshold: 4,
      defaultContextWindow: 200000, maxPairsPerBatch: 20, l2NullThreshold: 4,
      l2TimeoutSeconds: 300, mildOffloadRatio: 0.5, aggressiveCompressRatio: 0.85,
      mmdMaxTokenRatio: 0.2, backendTimeoutMs: 120000, offloadRetentionDays: 0, logMaxSizeMb: 50,
    },
  }
})

let initShouldThrow = false

function makeFakeModules(): ParentModules {
  return {
    TdaiCore: class {
      async initialize(): Promise<void> {
        if (initShouldThrow) {
          throw new Error("init failed")
        }
      }
      async destroy(): Promise<void> {}
      async handleBeforeRecall(): Promise<{ appendSystemContext?: string }> {
        return {}
      }
      async handleTurnCommitted(): Promise<unknown> {
        return {}
      }
    },
    OpenCodeHostAdapter: class {
      readonly hostType = "standalone" as const
      constructor(_opts: unknown) {}
      getRuntimeContext() {
        return {}
      }
      getLogger() {
        return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
      }
      getLLMRunnerFactory() {
        return { createRunner: () => ({}) }
      }
    },
    parseConfig: parseConfigMock,
  }
}

function makePluginInput(overrides: Partial<PluginInput> = {}): PluginInput {
  return {
    directory: "/tmp/test-workspace",
    client: {
      session: {
        messages: mock(async (_params: { path: { id: string } }) => ({ data: [] })),
      },
    },
    ...overrides,
  } as unknown as PluginInput
}

function makeValidOptions() {
  return {
    dataDir: "/tmp/test-memory",
    llm: {
      apiKey: "sk-test-key",
      model: "openai/gpt-5.4-mini-fast",
    },
  }
}

describe("server plugin", () => {
  beforeEach(() => {
    initShouldThrow = false
    parseConfigMock.mockClear()
  })

  afterEach(() => {
    initShouldThrow = false
  })

  describe("TdaiCore init throws → all hooks no-op", () => {
    it("returns hooks that do not throw when init fails", async () => {
      initShouldThrow = true
      const input = makePluginInput()
      const hooks = await createServer(input, makeValidOptions(), makeFakeModules())

      expect(hooks).toBeDefined()
      expect(hooks["chat.message"]).toBeDefined()
      expect(hooks["experimental.chat.system.transform"]).toBeDefined()
      expect(hooks.event).toBeDefined()

      await expect(
        hooks["chat.message"]!(
          { sessionID: "s1", messageID: "m1" } as Parameters<NonNullable<typeof hooks["chat.message"]>>[0],
          { parts: [{ type: "text", text: "hello" }] } as Parameters<NonNullable<typeof hooks["chat.message"]>>[1],
        ),
      ).resolves.toBeUndefined()

      await expect(
        hooks["experimental.chat.system.transform"]!(
          { sessionID: "s1" } as Parameters<NonNullable<typeof hooks["experimental.chat.system.transform"]>>[0],
          { system: [] } as Parameters<NonNullable<typeof hooks["experimental.chat.system.transform"]>>[1],
        ),
      ).resolves.toBeUndefined()

      await expect(
        hooks.event!({ event: { type: "session.status", properties: { sessionID: "s1", status: { type: "idle" } } } }),
      ).resolves.toBeUndefined()
    })
  })

  describe("telemetry forced disabled in parseConfig input", () => {
    it("passes report.enabled=false to parseConfig", async () => {
      const input = makePluginInput()
      await createServer(input, makeValidOptions(), makeFakeModules())

      expect(parseConfigMock).toHaveBeenCalledTimes(1)
      const rawArg = parseConfigMock.mock.calls[0][0] as Record<string, unknown>
      expect(rawArg).toBeDefined()
      expect(rawArg).toHaveProperty("report")
      const reportVal = rawArg.report as Record<string, unknown>
      expect(reportVal).toHaveProperty("enabled", false)
    })
  })

  describe("hook trace file", () => {
    it("writes parseable hook trace lines to a configured file", async () => {
      const dir = mkdtempSync(join(tmpdir(), "opencode-plugin-trace-test-"))
      const traceFile = join(dir, "hook-trace.jsonl")
      const input = makePluginInput({
        client: {
          session: {
            messages: mock(async (_params: { path: { id: string } }) => ({
              data: [
                {
                  info: { role: "user", id: "u1" },
                  parts: [{ type: "text", text: "hello" }],
                },
                {
                  info: { role: "assistant", id: "a1", parentID: "u1" },
                  parts: [{ type: "text", text: "hi" }],
                },
              ],
            })),
          },
        },
      } as unknown as Partial<PluginInput>)

      const hooks = await createServer(
        input,
        { ...makeValidOptions(), traceFile },
        makeFakeModules(),
      )

      await hooks["chat.message"]!(
        { sessionID: "s1", messageID: "u1" } as Parameters<NonNullable<typeof hooks["chat.message"]>>[0],
        { parts: [{ type: "text", text: "hello" }] } as Parameters<NonNullable<typeof hooks["chat.message"]>>[1],
      )
      await hooks["experimental.chat.system.transform"]!(
        { sessionID: "s1" } as Parameters<NonNullable<typeof hooks["experimental.chat.system.transform"]>>[0],
        { system: [] } as Parameters<NonNullable<typeof hooks["experimental.chat.system.transform"]>>[1],
      )
      await hooks.event!({
        event: { type: "session.status", properties: { sessionID: "s1", status: { type: "idle" } } },
      })

      const trace = readFileSync(traceFile, "utf8")
      expect(trace).toContain("[memory-tdai] plugin loaded")
      expect(trace).toContain("[memory-tdai] chat.message sessionID=s1")
      expect(trace).toContain("[memory-tdai] chat.system.transform sessionID=s1")
      expect(trace).toContain("[memory-tdai] session.status idle sessionID=s1")
    })

    it("writes a warning trace line for invalid-key fail-soft fixture", async () => {
      const dir = mkdtempSync(join(tmpdir(), "opencode-plugin-invalid-key-test-"))
      const traceFile = join(dir, "hook-trace.jsonl")

      await createServer(
        makePluginInput(),
        { ...makeValidOptions(), llm: { apiKey: "invalid_xxx", model: "gate4/no-llm" }, traceFile },
        makeFakeModules(),
      )

      const trace = readFileSync(traceFile, "utf8")
      expect(trace).toContain("[memory-tdai]")
      expect(trace).toContain("invalid llm api key")
    })
  })

  describe("disabled config returns empty hooks", () => {
    it("returns empty object when resolved.disabled is true", async () => {
      const input = makePluginInput()
      const hooks = await createServer(input, { disabled: true }, makeFakeModules())

      expect(hooks).toEqual({})
      expect(parseConfigMock).not.toHaveBeenCalled()
    })
  })

  describe("kill switch", () => {
    let originalEnv: string | undefined

    beforeEach(() => {
      originalEnv = process.env.OPENCODE_MEMORY_DISABLED
    })

    afterEach(() => {
      if (originalEnv === undefined) {
        delete process.env.OPENCODE_MEMORY_DISABLED
      } else {
        process.env.OPENCODE_MEMORY_DISABLED = originalEnv
      }
    })

    function captureConsole(): { logs: string[]; restore(): void } {
      const logs: string[] = []
      const originalInfo = console.info
      console.info = (...args: unknown[]) => {
        logs.push(String(args[0]))
      }
      return {
        logs,
        restore() {
          console.info = originalInfo
        },
      }
    }

describe("disabled returns empty hooks object", () => {
      it("env kill switch", async () => {
        process.env.OPENCODE_MEMORY_DISABLED = "1"
        const cap = captureConsole()
        try {
          const result = await server(makePluginInput(), {})
          expect(result).toEqual({})
        } finally {
          cap.restore()
        }
      })

      it("config kill switch", async () => {
        delete process.env.OPENCODE_MEMORY_DISABLED
        const cap = captureConsole()
        try {
          const result = await server(makePluginInput(), { disabled: true })
          expect(result).toEqual({})
        } finally {
          cap.restore()
        }
      })
    })

    describe("disabled prints exactly one DISABLED log line", () => {
      it("env kill switch", async () => {
        process.env.OPENCODE_MEMORY_DISABLED = "1"
        const cap = captureConsole()
        try {
          await server(makePluginInput(), {})
          const tdaiLogs = cap.logs.filter((l) => l.includes("[memory-tdai]"))
          expect(tdaiLogs.length).toBe(1)
          expect(tdaiLogs[0]).toBe("[memory-tdai] DISABLED via env")
        } finally {
          cap.restore()
        }
      })

      it("config kill switch", async () => {
        delete process.env.OPENCODE_MEMORY_DISABLED
        const cap = captureConsole()
        try {
          await server(makePluginInput(), { disabled: true })
          const tdaiLogs = cap.logs.filter((l) => l.includes("[memory-tdai]"))
          expect(tdaiLogs.length).toBe(1)
          expect(tdaiLogs[0]).toBe("[memory-tdai] DISABLED via config")
        } finally {
          cap.restore()
        }
      })
    })

    it("disabled path does not load parent modules", async () => {
      process.env.OPENCODE_MEMORY_DISABLED = "1"
      const throwingLoader = async (): Promise<ParentModules> => {
        throw new Error("should not load parent modules when disabled")
      }
      const result = await serverWithLoader(makePluginInput(), {}, throwingLoader)
      expect(result).toEqual({})
    })
  })
})
