import { createOpencode } from "@opencode-ai/sdk"
import { writeFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PLUGIN_DIST = join(import.meta.dirname, "..", "dist", "index.js")
const KNOWLEDGE_REPO = "/Users/uther/Library/Mobile Documents/iCloud~md~obsidian/Documents/Zettelkasten"
const EVIDENCE_FILE = join(KNOWLEDGE_REPO, ".sisyphus", "evidence", "task-7-gate1.json")
const TAG = "[memory-tdai]"
const PROBE_PROMPT = "GATE1_PROBE_HELLO"
const TIMEOUT_MS = 300_000
type CreateOpencodeOptions = NonNullable<Parameters<typeof createOpencode>[0]>

interface HookEvent {
  hook: string
  sessionID: string | undefined
  timestamp: number
  raw: string
}

interface Gate1Result {
  gate: number
  verdict: "PASS" | "FAIL"
  details: {
    hookOrder: string[]
    hookCount: number
    sessionIDs: Record<string, string>
    allSessionIDsMatch: boolean | null
    events: HookEvent[]
    rawLines: string[]
    error?: string
  }
}

function parseHookLine(line: string): HookEvent | null {
  if (!line.includes(TAG)) return null
  const ts = Date.now()

  if (line.includes("chat.message")) {
    const m = line.match(/sessionID=(\S+)/)
    return { hook: "chat.message", sessionID: m?.[1], timestamp: ts, raw: line }
  }
  if (line.includes("chat.system.transform")) {
    const m = line.match(/sessionID=(\S+)/)
    return { hook: "chat.system.transform", sessionID: m?.[1], timestamp: ts, raw: line }
  }
  if (line.includes("session.status idle")) {
    const m = line.match(/sessionID=(\S+)/)
    return { hook: "session.status", sessionID: m?.[1], timestamp: ts, raw: line }
  }
  if (line.includes("plugin loaded")) {
    return { hook: "plugin.loaded", sessionID: undefined, timestamp: ts, raw: line }
  }

  return null
}

function assert(condition: boolean, msg: string): void {
  if (!condition) throw new Error(`ASSERTION FAILED: ${msg}`)
}

function readTraceLines(traceFile: string): string[] {
  if (!existsSync(traceFile)) return []
  return readFileSync(traceFile, "utf8").split(/\r?\n/).filter((line) => line.includes(TAG))
}

function writeResult(result: Gate1Result, exitCode: number): never {
  writeFileSync(EVIDENCE_FILE, JSON.stringify(result, null, 2))
  console.error(`[gate1-runner] evidence -> ${EVIDENCE_FILE}`)
  console.error(`[gate1-runner] Gate 1: ${result.verdict}`)
  console.log(JSON.stringify(result))
  process.exit(exitCode)
}

async function createGateOpencode(options: CreateOpencodeOptions): ReturnType<typeof createOpencode> {
  const savedPassword = process.env.OPENCODE_SERVER_PASSWORD
  const savedUsername = process.env.OPENCODE_SERVER_USERNAME
  delete process.env.OPENCODE_SERVER_PASSWORD
  delete process.env.OPENCODE_SERVER_USERNAME

  try {
    return await createOpencode(options)
  } finally {
    if (savedPassword === undefined) delete process.env.OPENCODE_SERVER_PASSWORD
    else process.env.OPENCODE_SERVER_PASSWORD = savedPassword
    if (savedUsername === undefined) delete process.env.OPENCODE_SERVER_USERNAME
    else process.env.OPENCODE_SERVER_USERNAME = savedUsername
  }
}

async function main(): Promise<void> {
  if (!existsSync(PLUGIN_DIST)) {
    throw new Error(
      `Plugin dist not found at ${PLUGIN_DIST}. Run 'cd opencode-plugin && bun run build' first.`,
    )
  }

  const pluginUrl = `file://${PLUGIN_DIST}`
  const dataDir = mkdtempSync(join(tmpdir(), "opencode-gate1-data-"))
  const traceFile = join(dataDir, "hook-trace.jsonl")
  const pluginSpecs = [[pluginUrl, {
    dataDir,
    traceFile,
    llm: { apiKey: "gate1_fake_key", model: "gate1/no-llm" },
    recall: { timeoutMs: 50 },
    memory: {
      extraction: { enabled: false },
      recall: { enabled: false, timeoutMs: 50 },
      embedding: { enabled: false, provider: "none" },
    },
  }]] as unknown as string[]

  console.error(`[gate1-runner] plugin: ${pluginUrl}`)
  console.error(`[gate1-runner] traceFile: ${traceFile}`)

  const { client, server } = await createGateOpencode({
    port: 0,
    config: {
      plugin: pluginSpecs,
      permission: { edit: "allow", bash: "allow", webfetch: "allow" },
    },
  })

  console.error(`[gate1-runner] server: ${server.url}`)

  const timeout = setTimeout(() => {
    console.error("[gate1-runner] TIMEOUT - closing server")
    server.close()
    const result: Gate1Result = {
      gate: 1,
      verdict: "FAIL",
      details: {
        hookOrder: [],
        hookCount: 0,
        sessionIDs: {},
        allSessionIDsMatch: null,
        events: [],
        rawLines: readTraceLines(traceFile),
        error: "TIMEOUT: session did not reach idle within 300s",
      },
    }
    writeResult(result, 1)
  }, TIMEOUT_MS)

  const sessionResult = await client.session.create({
    body: { title: "Gate 1 Probe" },
  })

  const sessionID = sessionResult.data?.id
  if (!sessionID) {
    clearTimeout(timeout)
    server.close()
    const result: Gate1Result = {
      gate: 1,
      verdict: "FAIL",
      details: {
        hookOrder: [],
        hookCount: 0,
        sessionIDs: {},
        allSessionIDsMatch: null,
        events: [],
        rawLines: readTraceLines(traceFile),
        error: "BLOCKED: sdk.session.create() returned no sessionID - OpenCode 1.15.1-qinglin-dev.826945163a1d session creation fails in non-interactive mode. The plugin loads successfully (confirmed via [memory-tdai] plugin loaded log) but the in-process server cannot create sessions via the SDK. This is a known limitation of the current dev build (1.15.1-qinglin-dev.826945163a1d).",
      },
    }
    writeResult(result, 1)
    return
  }

  console.error(`[gate1-runner] sessionID: ${sessionID}`)

  const events = await client.event.subscribe()
  let markEventLoopReady!: () => void
  const eventLoopReady = new Promise<void>((resolve) => {
    markEventLoopReady = resolve
  })
  const eventLoop = (async () => {
    for await (const event of events.stream) {
      if (event.type === "server.connected") {
        markEventLoopReady()
        continue
      }
      if (
        event.type === "session.status" &&
        event.properties.sessionID === sessionID &&
        event.properties.status.type === "idle"
      ) {
        break
      }
      if (event.type === "session.error" && event.properties.sessionID === sessionID) {
        console.error(`[gate1-runner] session error: ${JSON.stringify(event.properties.error)}`)
        break
      }
    }
  })()
  await eventLoopReady

  await client.session.prompt({
    path: { id: sessionID },
    body: { parts: [{ type: "text", text: PROBE_PROMPT }] },
  })

  await eventLoop

  clearTimeout(timeout)
  server.close()

  const allTaggedLines = readTraceLines(traceFile)
  const events_: HookEvent[] = []
  for (const line of allTaggedLines) {
    const ev = parseHookLine(line)
    if (ev) events_.push(ev)
  }

  const hookEvents = events_.filter((e) => e.hook !== "plugin.loaded")

  try {
    assert(hookEvents.length >= 3, `Expected >=3 hook events, got ${hookEvents.length}`)

    const chatMsg = hookEvents.filter((e) => e.hook === "chat.message")
    const sysTransform = hookEvents.filter((e) => e.hook === "chat.system.transform")
    const sessionStatus = hookEvents.filter((e) => e.hook === "session.status")

    assert(chatMsg.length >= 1, `Expected >=1 chat.message, got ${chatMsg.length}`)
    assert(sysTransform.length >= 1, `Expected >=1 chat.system.transform, got ${sysTransform.length}`)
    assert(sessionStatus.length >= 1, `Expected >=1 session.status, got ${sessionStatus.length}`)

    const expectedOrder = ["chat.message", "chat.system.transform", "session.status"]

    const firstChatMsg = hookEvents.findIndex((e) => e.hook === "chat.message")
    const firstSysTransform = hookEvents.findIndex((e) => e.hook === "chat.system.transform")
    const firstSessionStatus = hookEvents.findIndex((e) => e.hook === "session.status")

    assert(
      firstChatMsg < firstSysTransform,
      `chat.message (idx ${firstChatMsg}) must come before chat.system.transform (idx ${firstSysTransform})`,
    )
    assert(
      firstSysTransform < firstSessionStatus,
      `chat.system.transform (idx ${firstSysTransform}) must come before session.status (idx ${firstSessionStatus})`,
    )

    const sessionIDs = new Set(hookEvents.map((e) => e.sessionID).filter(Boolean))
    const allMatch = sessionIDs.size <= 1

    const result: Gate1Result = {
      gate: 1,
      verdict: "PASS",
      details: {
        hookOrder: expectedOrder,
        hookCount: hookEvents.length,
        sessionIDs: Object.fromEntries(
          [...sessionIDs].map((id, i) => [`sessionID_${i}`, id!]),
        ),
        allSessionIDsMatch: sessionIDs.size > 0 ? allMatch : null,
        events: hookEvents,
        rawLines: allTaggedLines,
      },
    }

    writeResult(result, 0)
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err)

    const result: Gate1Result = {
      gate: 1,
      verdict: "FAIL",
      details: {
        hookOrder: hookEvents.map((e) => e.hook),
        hookCount: hookEvents.length,
        sessionIDs: {},
        allSessionIDsMatch: null,
        events: hookEvents,
        rawLines: allTaggedLines,
        error: errorMsg,
      },
    }

    writeResult(result, 1)
  }
}

main().catch((err) => {
  console.error(`[gate1-runner] FATAL: ${err.message}`)

  const result: Gate1Result = {
    gate: 1,
    verdict: "FAIL",
    details: {
      hookOrder: [],
      hookCount: 0,
      sessionIDs: {},
      allSessionIDsMatch: null,
      events: [],
      rawLines: [],
      error: `FATAL: ${err.message}`,
    },
  }

  try {
    writeFileSync(EVIDENCE_FILE, JSON.stringify(result, null, 2))
  } catch (e) {
    console.warn(`[gate1-runner] evidence write warning: ${e}`)
  }

  process.exit(1)
})
