import { createOpencode } from "@opencode-ai/sdk"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const REPO_ROOT = join(import.meta.dirname, "..", "..")
const PLUGIN_DIST = join(import.meta.dirname, "..", "dist", "index.js")
const KNOWLEDGE_REPO = "/Users/uther/Library/Mobile Documents/iCloud~md~obsidian/Documents/Zettelkasten"
const EVIDENCE_DIR = join(KNOWLEDGE_REPO, ".sisyphus", "evidence")
const VERDICT_FILE = join(EVIDENCE_DIR, "task-12-gate2.5-verdict.json")
const TIMEOUT_MS = 300_000
const POLL_MS = 250
const REPRO_COMMAND = `cd ${REPO_ROOT} && bun run opencode-plugin/script/gate2.5-runner.ts`
type CreateOpencodeOptions = NonNullable<Parameters<typeof createOpencode>[0]>

type Verdict = "PASS" | "FAIL" | "BLOCKED"
type SessionName = "sessionA" | "sessionB"

interface CaptureRecord {
  namespace: string
  sessionID: string
  userMessageID: string
  userText: string
  assistantMessageID: string
  assistantText: string
  capturedAt: number
}

interface L0Record {
  sessionKey?: string
  sessionId?: string
  recordedAt?: string
  id?: string
  role?: string
  content?: string
  timestamp?: number
}

interface StateFileData {
  captures: CaptureRecord[]
  dedupCount: number
}

interface MessageRecord {
  info: {
    id: string
    role: string
  }
}

interface SessionEvidence {
  name: SessionName
  workdir: string
  sessionID?: string
  captureCount: number
  expectedCaptureCount: number
  userMessageIDs: string[]
  assistantMessageIDs: string[]
  captureUserMessageIDs: string[]
  captureAssistantMessageIDs: string[]
  allCaptureUserIDsInMessages: boolean
  allCaptureAssistantIDsInMessages: boolean
  rawSessionCreate?: unknown
  rawMessagesResult?: unknown
  error?: string
}

interface VerdictEvidence {
  verdict: Verdict
  error?: string
  reproductionCommand: string
  pluginUrl: string
  stateFile: string
  captureSource: "l0-jsonl"
  details: {
    sessionA: SessionEvidence
    sessionB: SessionEvidence
    dedupCount: number
    expectedDedupCount: number
    capturesDoNotOverlap: boolean
    totalCaptures: number
    lifecycleAssertionsRan: boolean
    directFakeTurnStoreConstruction: false
  }
  raw?: unknown
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf-8")
}

function stringifyError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`
  return String(err)
}

function emptySessionEvidence(name: SessionName, workdir: string, expectedCaptureCount: number): SessionEvidence {
  return {
    name,
    workdir,
    captureCount: 0,
    expectedCaptureCount,
    userMessageIDs: [],
    assistantMessageIDs: [],
    captureUserMessageIDs: [],
    captureAssistantMessageIDs: [],
    allCaptureUserIDsInMessages: false,
    allCaptureAssistantIDsInMessages: false,
  }
}

function parseL0Records(dataDir: string): L0Record[] {
  const conversationsDir = join(dataDir, "conversations")
  if (!existsSync(conversationsDir)) return []

  const records: L0Record[] = []
  for (const fileName of readdirSync(conversationsDir).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()) {
    const raw = readFileSync(join(conversationsDir, fileName), "utf-8")
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue
      const parsed = JSON.parse(line) as L0Record
      records.push(parsed)
    }
  }
  return records.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
}

function pairL0Records(records: L0Record[]): CaptureRecord[] {
  const captures: CaptureRecord[] = []
  const pendingUsers = new Map<string, L0Record>()

  for (const record of records) {
    const sessionID = record.sessionId ?? ""
    if (!sessionID) continue
    if (record.role === "user") {
      pendingUsers.set(sessionID, record)
      continue
    }
    if (record.role !== "assistant") continue

    const user = pendingUsers.get(sessionID)
    if (!user) continue
    pendingUsers.delete(sessionID)

    captures.push({
      namespace: record.sessionKey ?? "",
      sessionID,
      userMessageID: user.id ?? "",
      userText: user.content ?? "",
      assistantMessageID: record.id ?? "",
      assistantText: record.content ?? "",
      capturedAt: Date.parse(record.recordedAt ?? "") || record.timestamp || Date.now(),
    })
  }

  return captures
}

function readStateFile(dataDir: string): StateFileData {
  const captures = pairL0Records(parseL0Records(dataDir))
  return { captures, dedupCount: captures.length }
}

function clearDataDir(dataDir: string): void {
  if (existsSync(dataDir)) rmSync(dataDir, { recursive: true, force: true })
  mkdirSync(dataDir, { recursive: true })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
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

async function withProcessEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const original = process.env
  process.env = { ...original }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await fn()
  } finally {
    process.env = original
  }
}

async function waitForCaptureCount(dataDir: string, expected: number): Promise<StateFileData> {
  const started = Date.now()
  while (Date.now() - started < TIMEOUT_MS) {
    const data = readStateFile(dataDir)
    if (data.captures.length >= expected) return data
    await sleep(POLL_MS)
  }
  throw new Error(`Timed out waiting for ${expected} L0 capture(s) in ${join(dataDir, "conversations")}`)
}

function messageIDsByRole(messages: MessageRecord[], role: "user" | "assistant"): string[] {
  return messages.filter((message) => message.info.role === role).map((message) => message.info.id)
}

function assert(condition: boolean, msg: string): void {
  if (!condition) throw new Error(`ASSERTION FAILED: ${msg}`)
}

async function createSession(
  client: Awaited<ReturnType<typeof createOpencode>>["client"],
  name: SessionName,
  workdir: string,
): Promise<string | { blocked: string; raw: unknown }> {
  const result = await client.session.create({
    body: { title: `Gate 2.5 ${name}` },
    query: { directory: workdir },
  })
  const sessionID = result.data?.id
  if (!sessionID) {
    return {
      blocked: `BLOCKED: sdk.session.create() returned no sessionID for ${name}; raw=${JSON.stringify(result)}`,
      raw: result,
    }
  }
  return sessionID
}

async function sendTurns(
  client: Awaited<ReturnType<typeof createOpencode>>["client"],
  sessionID: string,
  workdir: string,
  name: SessionName,
  count: number,
  dataDir: string,
): Promise<void> {
  for (let i = 1; i <= count; i++) {
    await client.session.prompt({
      path: { id: sessionID },
      query: { directory: workdir },
      body: {
        parts: [
          {
            type: "text",
            text: `Gate 2.5 ${name} turn ${i}: reply with OK ${i} only.`,
          },
        ],
      },
    })
    await waitForCaptureCount(dataDir, name === "sessionA" ? i : 3 + i)
  }
}

async function readMessages(
  client: Awaited<ReturnType<typeof createOpencode>>["client"],
  sessionID: string,
  workdir: string,
): Promise<{ raw: unknown; messages: MessageRecord[] }> {
  const result = await client.session.messages({
    path: { id: sessionID },
    query: { directory: workdir },
  })
  return { raw: result, messages: (result.data ?? []) as MessageRecord[] }
}

function buildSessionEvidence(
  base: SessionEvidence,
  captures: CaptureRecord[],
  messagesRaw: unknown,
  messages: MessageRecord[],
): SessionEvidence {
  const userMessageIDs = messageIDsByRole(messages, "user")
  const assistantMessageIDs = messageIDsByRole(messages, "assistant")
  const captureUserMessageIDs = captures.map((capture) => capture.userMessageID)
  const captureAssistantMessageIDs = captures.map((capture) => capture.assistantMessageID)
  return {
    ...base,
    rawMessagesResult: messagesRaw,
    captureCount: captures.length,
    userMessageIDs,
    assistantMessageIDs,
    captureUserMessageIDs,
    captureAssistantMessageIDs,
    allCaptureUserIDsInMessages: captureUserMessageIDs.every((id) => userMessageIDs.includes(id)),
    allCaptureAssistantIDsInMessages: captureAssistantMessageIDs.every((id) => assistantMessageIDs.includes(id)),
  }
}

function noOverlap(a: CaptureRecord[], b: CaptureRecord[]): boolean {
  const keysA = new Set(a.map((capture) => `${capture.namespace}:${capture.userMessageID}:${capture.assistantMessageID}`))
  return b.every((capture) => !keysA.has(`${capture.namespace}:${capture.userMessageID}:${capture.assistantMessageID}`))
}

async function main(): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true })

  const pluginUrl = `file://${PLUGIN_DIST}`
  const workdirA = mkdtempSync(join(tmpdir(), "opencode-gate25-a-"))
  const workdirB = mkdtempSync(join(tmpdir(), "opencode-gate25-b-"))
  const dataDir = mkdtempSync(join(tmpdir(), "opencode-gate25-data-"))
  const stateFile = join(dataDir, "conversations")
  let sessionA = emptySessionEvidence("sessionA", workdirA, 3)
  let sessionB = emptySessionEvidence("sessionB", workdirB, 2)
  let server: Awaited<ReturnType<typeof createOpencode>>["server"] | undefined

  if (!existsSync(PLUGIN_DIST)) {
    const error = `Plugin dist not found at ${PLUGIN_DIST}. Run 'cd opencode-plugin && bun run build' first.`
    writeJson(VERDICT_FILE, {
      verdict: "BLOCKED",
      error,
      reproductionCommand: REPRO_COMMAND,
      pluginUrl,
      stateFile,
      captureSource: "l0-jsonl",
      details: {
        sessionA,
        sessionB,
        dedupCount: 0,
        expectedDedupCount: 5,
        capturesDoNotOverlap: false,
        totalCaptures: 0,
        lifecycleAssertionsRan: false,
        directFakeTurnStoreConstruction: false,
      },
    } satisfies VerdictEvidence)
    process.exit(1)
  }

  clearDataDir(dataDir)

  try {
    const pluginSpecs = [[pluginUrl, {
      dataDir,
      llm: { apiKey: "gate25_fake_key", model: "gate25/no-llm" },
      recall: { timeoutMs: 50 },
      memory: {
        extraction: { enabled: false },
        recall: { enabled: false },
        embedding: { enabled: false, provider: "none" },
      },
    }]] as unknown as string[]

    const created = await withProcessEnv({ MEMORY_TENCENTDB_LLM_API_KEY: undefined }, async () => createGateOpencode({
      port: 0,
      timeout: 30_000,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      config: {
        plugin: pluginSpecs,
        permission: { edit: "deny", bash: "deny", webfetch: "deny" },
        tools: {},
      },
    }))
    server = created.server

    const createdA = await createSession(created.client, "sessionA", workdirA)
    if (typeof createdA !== "string") {
      sessionA = { ...sessionA, rawSessionCreate: createdA.raw, error: createdA.blocked }
      throw new Error(createdA.blocked)
    }
    sessionA = { ...sessionA, sessionID: createdA }

    const createdB = await createSession(created.client, "sessionB", workdirB)
    if (typeof createdB !== "string") {
      sessionB = { ...sessionB, rawSessionCreate: createdB.raw, error: createdB.blocked }
      throw new Error(createdB.blocked)
    }
    sessionB = { ...sessionB, sessionID: createdB }

    await sendTurns(created.client, createdA, workdirA, "sessionA", 3, dataDir)
    await sendTurns(created.client, createdB, workdirB, "sessionB", 2, dataDir)

    const state = await waitForCaptureCount(dataDir, 5)
    const capturesA = state.captures.filter((capture) => capture.sessionID === createdA)
    const capturesB = state.captures.filter((capture) => capture.sessionID === createdB)
    const messagesA = await readMessages(created.client, createdA, workdirA)
    const messagesB = await readMessages(created.client, createdB, workdirB)

    sessionA = buildSessionEvidence(sessionA, capturesA, messagesA.raw, messagesA.messages)
    sessionB = buildSessionEvidence(sessionB, capturesB, messagesB.raw, messagesB.messages)

    const capturesDoNotOverlap = noOverlap(capturesA, capturesB)
    assert(sessionA.captureCount === 3, `sessionA captures length must be 3, got ${sessionA.captureCount}`)
    assert(sessionB.captureCount === 2, `sessionB captures length must be 2, got ${sessionB.captureCount}`)
    assert(sessionA.allCaptureUserIDsInMessages, "sessionA capture userMessageID must exist in messages.list user IDs")
    assert(sessionA.allCaptureAssistantIDsInMessages, "sessionA capture assistantMessageID must exist in messages.list assistant IDs")
    assert(sessionB.allCaptureUserIDsInMessages, "sessionB capture userMessageID must exist in messages.list user IDs")
    assert(sessionB.allCaptureAssistantIDsInMessages, "sessionB capture assistantMessageID must exist in messages.list assistant IDs")
    assert(capturesDoNotOverlap, "sessionA and sessionB captures must not overlap")
    assert(state.dedupCount === 5, `dedup count must be 5, got ${state.dedupCount}`)

    const verdict: VerdictEvidence = {
      verdict: "PASS",
      reproductionCommand: REPRO_COMMAND,
      pluginUrl,
      stateFile,
      captureSource: "l0-jsonl",
      details: {
        sessionA,
        sessionB,
        dedupCount: state.dedupCount,
        expectedDedupCount: 5,
        capturesDoNotOverlap,
        totalCaptures: state.captures.length,
        lifecycleAssertionsRan: true,
        directFakeTurnStoreConstruction: false,
      },
    }
    writeJson(VERDICT_FILE, verdict)
    console.error(`[gate2.5-runner] verdict evidence -> ${VERDICT_FILE}`)
    console.error("[gate2.5-runner] Gate 2.5: PASS")
    console.log(JSON.stringify(verdict))
    process.exit(0)
  } catch (err) {
    const error = stringifyError(err)
    const state = readStateFile(dataDir)
    const verdict: VerdictEvidence = {
      verdict: error.includes("sdk.session.create() returned no sessionID") ? "BLOCKED" : "FAIL",
      error,
      reproductionCommand: REPRO_COMMAND,
      pluginUrl,
      stateFile,
      captureSource: "l0-jsonl",
      details: {
        sessionA,
        sessionB,
        dedupCount: state.dedupCount,
        expectedDedupCount: 5,
        capturesDoNotOverlap: false,
        totalCaptures: state.captures.length,
        lifecycleAssertionsRan: false,
        directFakeTurnStoreConstruction: false,
      },
      raw: { captures: state.captures },
    }
    writeJson(VERDICT_FILE, verdict)
    console.error(`[gate2.5-runner] verdict evidence -> ${VERDICT_FILE}`)
    console.error(`[gate2.5-runner] Gate 2.5: ${verdict.verdict}`)
    console.log(JSON.stringify(verdict))
    process.exit(1)
  } finally {
    server?.close()
  }
}

main().catch((err) => {
  const error = `FATAL: ${stringifyError(err)}`
  const verdict: VerdictEvidence = {
    verdict: "BLOCKED",
    error,
    reproductionCommand: REPRO_COMMAND,
    pluginUrl: `file://${PLUGIN_DIST}`,
    stateFile: "",
    captureSource: "l0-jsonl",
    details: {
      sessionA: emptySessionEvidence("sessionA", "", 3),
      sessionB: emptySessionEvidence("sessionB", "", 2),
      dedupCount: 0,
      expectedDedupCount: 5,
      capturesDoNotOverlap: false,
      totalCaptures: 0,
      lifecycleAssertionsRan: false,
      directFakeTurnStoreConstruction: false,
    },
  }
  try {
    writeJson(VERDICT_FILE, verdict)
  } catch (writeErr) {
    console.warn(`[gate2.5-runner] evidence write warning: ${writeErr}`)
  }
  console.error(`[gate2.5-runner] ${error}`)
  process.exit(1)
})
