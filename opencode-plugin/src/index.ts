import type { Plugin, PluginInput, PluginModule } from "@opencode-ai/plugin"
import type { TextPart } from "@opencode-ai/sdk"
import { appendFileSync } from "node:fs"
import { resolvePluginConfig } from "./plugin-config.js"
import { createRecallHandler, type RecallResultLike } from "./hooks/recall.js"
import { createCaptureHandler, type OpenCodeEvent } from "./hooks/capture.js"
import { CircuitBreaker } from "./circuit-breaker.js"
import { TurnCache } from "./hooks/turn-cache.js"

const TAG = "[memory-tdai]"

function writeTrace(traceFile: string | undefined, line: string): void {
  if (!traceFile) return
  appendFileSync(traceFile, `${line}\n`)
}

function warnTrace(traceFile: string | undefined, line: string): void {
  console.warn(line)
  writeTrace(traceFile, line)
}

function extractText(parts: { type: string; text?: string }[]): string {
  return parts
    .filter((p): p is TextPart => p.type === "text")
    .map((p) => p.text)
    .join("\n")
}

interface TdaiCoreInstance {
  initialize(): Promise<void>
  destroy(): Promise<void>
  handleBeforeRecall(userText: string, sessionKey: string): Promise<RecallResultLike>
  handleTurnCommitted(turn: unknown): Promise<unknown>
}

interface TdaiCoreCtor {
  new (opts: {
    hostAdapter: unknown
    config: unknown
    sessionFilter?: unknown
    instanceId?: string
  }): TdaiCoreInstance
}

interface OpenCodeHostAdapterCtor {
  new (opts: {
    dataDir: string
    workspaceDir: string
    llmConfig: { baseUrl: string; apiKey: string; model: string; timeoutMs?: number }
    logger?: unknown
    defaultUserId?: string
  }): {
    readonly hostType: "standalone"
    getRuntimeContext(): unknown
    getLogger(): unknown
    getLLMRunnerFactory(): unknown
  }
}

type ParseConfigFn = (raw: Record<string, unknown> | undefined) => Record<string, unknown>

export interface ParentModules {
  TdaiCore: TdaiCoreCtor
  OpenCodeHostAdapter: OpenCodeHostAdapterCtor
  parseConfig: ParseConfigFn
}

function dynamicImport(specifier: string): Promise<unknown> {
  return import(specifier)
}

async function loadParentModules(): Promise<ParentModules> {
  const [{ TdaiCore }, { OpenCodeHostAdapter }, { parseConfig }] = await Promise.all([
    dynamicImport("../../src/core/tdai-core.js") as Promise<{ TdaiCore: TdaiCoreCtor }>,
    dynamicImport("../../src/adapters/opencode/host-adapter.js") as Promise<{ OpenCodeHostAdapter: OpenCodeHostAdapterCtor }>,
    dynamicImport("../../src/config.js") as Promise<{ parseConfig: ParseConfigFn }>,
  ])
  return { TdaiCore, OpenCodeHostAdapter, parseConfig }
}

export async function serverWithLoader(
  input: PluginInput,
  options: Record<string, unknown>,
  loadModules: () => Promise<ParentModules>,
): Promise<Record<string, unknown>> {
  const resolved = resolvePluginConfig(options)
  if (resolved.disabled) {
    const source = process.env.OPENCODE_MEMORY_DISABLED === "1" ? "env" : "config"
    const line = `${TAG} DISABLED via ${source}`
    console.info(line)
    writeTrace(resolved.traceFile, line)
    return {}
  }
  const modules = await loadModules()
  return createServer(input, options, modules)
}

export const server: Plugin = async (input: PluginInput, options = {}) => {
  return serverWithLoader(input, options, loadParentModules)
}

export async function createServer(
  input: PluginInput,
  options: Record<string, unknown>,
  modules: ParentModules,
) {
  const { TdaiCore, OpenCodeHostAdapter, parseConfig } = modules
  const workspaceRoot = input.directory
  const resolved = resolvePluginConfig(options)

  const pluginLoadedLine = `${TAG} plugin loaded, dir=${workspaceRoot}`
  console.info(pluginLoadedLine)
  writeTrace(resolved.traceFile, pluginLoadedLine)

  if (resolved.llm.apiKey === "invalid_xxx") {
    warnTrace(resolved.traceFile, `${TAG} invalid llm api key configured`)
  }

  if (resolved.disabled) {
    return {}
  }

  const memoryConfig: Record<string, unknown> = {
    ...(resolved.memory as Record<string, unknown>),
    report: { enabled: false },
  }
  const cfg = parseConfig(memoryConfig)

  const hostAdapter = new OpenCodeHostAdapter({
    dataDir: resolved.dataDir,
    workspaceDir: workspaceRoot,
    llmConfig: {
      baseUrl: resolved.llm.baseUrl ?? "https://api.openai.com/v1",
      apiKey: resolved.llm.apiKey ?? "",
      model: resolved.llm.model,
      timeoutMs: resolved.llm.timeoutMs,
    },
  })

  const core = new TdaiCore({
    hostAdapter,
    config: cfg,
  })

  const circuitBreaker = new CircuitBreaker()
  const cache = new TurnCache()

  try {
    if (process.env.MEMORY_TENCENTDB_FORCE_VEC_FAIL === "1") {
      throw new Error("forced sqlite-vec load fail")
    }
    await core.initialize()
    console.info(`${TAG} core initialized`)
  } catch (err) {
    warnTrace(resolved.traceFile, `${TAG} core init failed: ${String(err)}`)
    circuitBreaker.forceOpen(String(err))
    return {
      "chat.message": async () => {},
      "experimental.chat.system.transform": async () => {},
      event: async () => {},
    }
  }

  function onDestroyError(err: unknown): void {
    console.warn(`${TAG} core.destroy failed: ${String(err)}`)
  }

  process.on("SIGTERM", () => {
    core.destroy().catch(onDestroyError)
  })
  process.on("SIGINT", () => {
    core.destroy().catch(onDestroyError)
  })

  const recallHandler = createRecallHandler(core, resolved, cache, circuitBreaker, workspaceRoot)
  const captureHandler = createCaptureHandler(core, resolved, cache, circuitBreaker, workspaceRoot)
  const { client } = input

  return {
    "chat.message": async (
      hookInput: { sessionID: string; messageID?: string },
      output: { parts: { type: string; text?: string }[] },
    ) => {
      const text = extractText(output.parts)
      cache.cacheUserPrompt(hookInput.sessionID, hookInput.messageID ?? "unknown", text)
      const line = `${TAG} chat.message sessionID=${hookInput.sessionID} messageID=${hookInput.messageID}`
      console.info(line)
      writeTrace(resolved.traceFile, line)
    },

    "experimental.chat.system.transform": async (
      hookInput: { sessionID?: string },
      output: { system: string[] },
    ) => {
      if (hookInput.sessionID) {
        writeTrace(resolved.traceFile, `${TAG} chat.system.transform sessionID=${hookInput.sessionID}`)
        if (process.env.MEMORY_TENCENTDB_FORCE_RECALL_THROW === "1") {
          warnTrace(resolved.traceFile, `${TAG} recall failed sessionID=${hookInput.sessionID} error=forced recall throw`)
          return
        }
      }
      await recallHandler(hookInput, output)
    },

    event: async ({ event }: { event: unknown }) => {
      const maybeEvent = event as OpenCodeEvent
      if (maybeEvent.type === "session.status" && maybeEvent.properties?.status?.type === "idle" && maybeEvent.properties.sessionID) {
        writeTrace(resolved.traceFile, `${TAG} session.status idle sessionID=${maybeEvent.properties.sessionID}`)
        if (process.env.MEMORY_TENCENTDB_FORCE_CAPTURE_THROW === "1") {
          warnTrace(resolved.traceFile, `${TAG} capture rejected sessionID=${maybeEvent.properties.sessionID} error=forced capture throw`)
          return
        }
      }
      await captureHandler(event as OpenCodeEvent, client)
    },
  }
}

const pluginModule: PluginModule = { id: "memory-tencentdb-opencode", server }
export default pluginModule
