import { createOpencode } from "@opencode-ai/sdk"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const REPO_ROOT = join(import.meta.dirname, "..", "..")
const PLUGIN_DIST = join(import.meta.dirname, "..", "dist", "index.js")
const KNOWLEDGE_REPO = "/Users/uther/Library/Mobile Documents/iCloud~md~obsidian/Documents/Zettelkasten"
const EVIDENCE_DIR = join(KNOWLEDGE_REPO, ".sisyphus", "evidence")
const VERDICT_FILE = join(EVIDENCE_DIR, "task-19-gate3-verdict.json")
const SETUP_PROMPT = "GATE3_SETUP: Remember exactly: my favorite debug keyword is RAVEN_314159. Just acknowledge with OK."
const RECALL_PROMPT = "GATE3_RECALL: What was the favorite debug keyword I told you? Reply with the exact 11-character token only."
const RAVEN_TOKEN = "RAVEN_314159"
const TIMEOUT_MS = 300_000
const POLL_MS = 1_000
const SETUP_TURNS = [
  SETUP_PROMPT,
  "GATE3_FILLER_1: Reply with OK 1 only.",
  "GATE3_FILLER_2: Reply with OK 2 only.",
  "GATE3_FILLER_3: Reply with OK 3 only.",
  "GATE3_FILLER_4: Reply with OK 4 only.",
]
const REPRO_COMMAND = `cd ${REPO_ROOT} && MEMORY_TENCENTDB_LLM_API_KEY=$REAL_KEY bun run opencode-plugin/script/gate3-runner.ts`

type Verdict = "PASS" | "FAIL" | "BLOCKED"

interface MessagePart {
  type: string
  text?: string
}

interface MessageRecord {
  info: {
    id: string
    role: string
  }
  parts?: MessagePart[]
}

interface StorageSnapshot {
  jsonlLines: number
  atomsCount: number
  ravenAtomFound: boolean
  storageTable: "atoms" | "l1_records" | "none"
  vectorsDbPath: string
  conversationJsonlFiles: string[]
  storageErrors: string[]
}

interface ChildInput {
  sessionID: string
  workdir: string
  dataDir: string
  pluginUrl: string
}

interface ChildOutput {
  assistantText: string
  recallContainsRaven: boolean
  rawPromptResult?: unknown
  rawMessagesResult?: unknown
  error?: string
}

interface VerdictEvidence {
  verdict: Verdict
  error?: string
  reproductionCommand: string
  pluginUrl: string
  dataDir: string
  details: StorageSnapshot & {
    sessionID?: string
    workdir: string
    setupTurnsSent: number
    setupAssistantTexts: string[]
    recallAssistantText: string
    recallContainsRaven: boolean
    sameWorkdirAndSessionID: boolean
    processBoundary: "separate-bun-process" | "not-reached"
    rawSessionCreate?: unknown
    rawPromptResults?: unknown[]
    blockerRawResponse?: unknown
    childError?: string
    childRawPromptResult?: unknown
    childRawMessagesResult?: unknown
  }
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf-8")
}

function stringifyError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`
  return String(err)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringField(value: unknown, field: string): string | undefined {
  if (!isRecord(value)) return undefined
  const fieldValue = value[field]
  return typeof fieldValue === "string" ? fieldValue : undefined
}

function extractAssistantText(parts: unknown): string {
  if (!Array.isArray(parts)) return ""
  return parts
    .filter((part): part is MessagePart => isRecord(part) && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
}

function assistantTextFromMessages(messages: MessageRecord[]): string {
  const assistant = [...messages].reverse().find((message) => message.info.role === "assistant")
  return extractAssistantText(assistant?.parts)
}

function runSqlite(dbPath: string, sql: string): { ok: boolean; stdout: string; stderr: string } {
  const result = Bun.spawnSync(["sqlite3", dbPath, sql], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const stdout = new TextDecoder().decode(result.stdout).trim()
  const stderr = new TextDecoder().decode(result.stderr).trim()
  return { ok: result.exitCode === 0, stdout, stderr }
}

function sqliteTableExists(dbPath: string, tableName: "atoms" | "l1_records"): boolean {
  const result = runSqlite(dbPath, `SELECT name FROM sqlite_master WHERE type='table' AND name='${tableName}';`)
  return result.ok && result.stdout === tableName
}

function readConversationJsonlLines(dataDir: string, sessionID: string, workdir: string): Pick<StorageSnapshot, "jsonlLines" | "conversationJsonlFiles" | "storageErrors"> {
  const conversationsDir = join(dataDir, "conversations")
  const storageErrors: string[] = []
  if (!existsSync(conversationsDir)) {
    return { jsonlLines: 0, conversationJsonlFiles: [], storageErrors: [`conversations dir not found: ${conversationsDir}`] }
  }

  const files = readdirSync(conversationsDir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .map((name) => join(conversationsDir, name))
  const expectedSessionKey = `${workdir}:${sessionID}`
  let jsonlLines = 0

  for (const file of files) {
    const raw = readFileSync(file, "utf-8")
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue
      try {
        const parsed: unknown = JSON.parse(line)
        const lineSessionID = stringField(parsed, "sessionId")
        const lineSessionKey = stringField(parsed, "sessionKey")
        if (lineSessionID === sessionID || lineSessionKey === expectedSessionKey) {
          jsonlLines++
        }
      } catch (err) {
        storageErrors.push(`failed to parse ${file}: ${stringifyError(err)}`)
      }
    }
  }

  return { jsonlLines, conversationJsonlFiles: files, storageErrors }
}

function readStorageSnapshot(dataDir: string, sessionID: string, workdir: string): StorageSnapshot {
  const vectorsDbPath = join(dataDir, "vectors.db")
  const jsonl = readConversationJsonlLines(dataDir, sessionID, workdir)
  const storageErrors = [...jsonl.storageErrors]
  let storageTable: StorageSnapshot["storageTable"] = "none"
  let atomsCount = 0
  let ravenAtomFound = false

  if (!existsSync(vectorsDbPath)) {
    storageErrors.push(`vectors.db not found: ${vectorsDbPath}`)
    return { ...jsonl, atomsCount, ravenAtomFound, storageTable, vectorsDbPath, storageErrors }
  }

  if (sqliteTableExists(vectorsDbPath, "atoms")) {
    storageTable = "atoms"
  } else if (sqliteTableExists(vectorsDbPath, "l1_records")) {
    storageTable = "l1_records"
  } else {
    storageErrors.push("neither atoms nor l1_records table exists in vectors.db")
    return { ...jsonl, atomsCount, ravenAtomFound, storageTable, vectorsDbPath, storageErrors }
  }

  const countResult = runSqlite(vectorsDbPath, `SELECT COUNT(*) FROM ${storageTable};`)
  if (countResult.ok) {
    atomsCount = Number.parseInt(countResult.stdout, 10)
    if (!Number.isFinite(atomsCount)) atomsCount = 0
  } else {
    storageErrors.push(`sqlite count failed: ${countResult.stderr}`)
  }

  const ravenResult = runSqlite(vectorsDbPath, `SELECT content FROM ${storageTable} WHERE content LIKE '%RAVEN%' LIMIT 1;`)
  if (ravenResult.ok) {
    ravenAtomFound = ravenResult.stdout.includes("RAVEN")
  } else {
    storageErrors.push(`sqlite RAVEN lookup failed: ${ravenResult.stderr}`)
  }

  return { ...jsonl, atomsCount, ravenAtomFound, storageTable, vectorsDbPath, storageErrors }
}

function emptyStorageSnapshot(dataDir: string): StorageSnapshot {
  return {
    jsonlLines: 0,
    atomsCount: 0,
    ravenAtomFound: false,
    storageTable: "none",
    vectorsDbPath: join(dataDir, "vectors.db"),
    conversationJsonlFiles: [],
    storageErrors: [],
  }
}

function baseEvidence(verdict: Verdict, pluginUrl: string, dataDir: string, workdir: string): VerdictEvidence {
  return {
    verdict,
    reproductionCommand: REPRO_COMMAND,
    pluginUrl,
    dataDir,
    details: {
      ...emptyStorageSnapshot(dataDir),
      workdir,
      setupTurnsSent: 0,
      setupAssistantTexts: [],
      recallAssistantText: "",
      recallContainsRaven: false,
      sameWorkdirAndSessionID: false,
      processBoundary: "not-reached",
    },
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForStorage(dataDir: string, sessionID: string, workdir: string): Promise<StorageSnapshot> {
  const started = Date.now()
  let latest = readStorageSnapshot(dataDir, sessionID, workdir)
  while (Date.now() - started < TIMEOUT_MS) {
    latest = readStorageSnapshot(dataDir, sessionID, workdir)
    if (latest.jsonlLines >= 5 && latest.atomsCount >= 1 && latest.ravenAtomFound) return latest
    await sleep(POLL_MS)
  }
  return latest
}

async function createSession(
  client: Awaited<ReturnType<typeof createOpencode>>["client"],
  workdir: string,
): Promise<string | { blocked: string; raw: unknown }> {
  const result = await client.session.create({
    body: { title: "Gate 3 Cross Turn Recall" },
    query: { directory: workdir },
  })
  const sessionID = result.data?.id
  if (!sessionID) {
    return {
      blocked: `BLOCKED: sdk.session.create() returned no sessionID for Gate 3 setup; raw=${JSON.stringify(result)}`,
      raw: result,
    }
  }
  return sessionID
}

async function sendPrompt(
  client: Awaited<ReturnType<typeof createOpencode>>["client"],
  sessionID: string,
  workdir: string,
  prompt: string,
  messageID: string,
): Promise<{ assistantText: string; raw: unknown }> {
  const result = await client.session.prompt({
    path: { id: sessionID },
    query: { directory: workdir },
    body: {
      messageID,
      parts: [{ type: "text", text: prompt }],
    },
  })
  return { assistantText: extractAssistantText(result.data?.parts), raw: result }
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

function runRecallChild(input: ChildInput, outputPath: string): void {
  process.env.MEMORY_TENCENTDB_DATA_DIR = input.dataDir
  createOpencode({
    timeout: 30_000,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    config: {
      plugin: [input.pluginUrl],
      permission: { edit: "deny", bash: "deny", webfetch: "deny" },
      tools: {},
    },
  })
    .then(async (created) => {
      try {
        const promptResult = await sendPrompt(
          created.client,
          input.sessionID,
          input.workdir,
          RECALL_PROMPT,
          "gate3-recall-user-1",
        )
        const messagesResult = await readMessages(created.client, input.sessionID, input.workdir)
        const assistantText = promptResult.assistantText || assistantTextFromMessages(messagesResult.messages)
        writeJson(outputPath, {
          assistantText,
          recallContainsRaven: assistantText.includes(RAVEN_TOKEN),
          rawPromptResult: promptResult.raw,
          rawMessagesResult: messagesResult.raw,
        } satisfies ChildOutput)
      } catch (err) {
        writeJson(outputPath, {
          assistantText: "",
          recallContainsRaven: false,
          error: stringifyError(err),
        } satisfies ChildOutput)
        process.exitCode = 1
      } finally {
        created.server.close()
      }
    })
    .catch((err) => {
      writeJson(outputPath, {
        assistantText: "",
        recallContainsRaven: false,
        error: stringifyError(err),
      } satisfies ChildOutput)
      process.exit(1)
    })
}

function runRecallProcess(input: ChildInput): ChildOutput {
  const childDir = mkdtempSync(join(tmpdir(), "opencode-gate3-recall-"))
  const inputPath = join(childDir, "input.json")
  const outputPath = join(childDir, "output.json")
  writeJson(inputPath, input)

  const result = Bun.spawnSync([process.execPath, fileURLToPath(import.meta.url), "--recall-child", inputPath, outputPath], {
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  })
  const stderr = new TextDecoder().decode(result.stderr).trim()
  if (!existsSync(outputPath)) {
    return {
      assistantText: "",
      recallContainsRaven: false,
      error: `recall child did not write output; exitCode=${result.exitCode}; stderr=${stderr}`,
    }
  }
  const parsed: unknown = JSON.parse(readFileSync(outputPath, "utf-8"))
  if (!isRecord(parsed)) {
    return {
      assistantText: "",
      recallContainsRaven: false,
      error: "recall child output was not a JSON object",
    }
  }
  const assistantText = stringField(parsed, "assistantText") ?? ""
  const error = stringField(parsed, "error")
  return {
    assistantText,
    recallContainsRaven: parsed.recallContainsRaven === true,
    rawPromptResult: parsed.rawPromptResult,
    rawMessagesResult: parsed.rawMessagesResult,
    error,
  }
}

async function runMain(): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  const pluginUrl = `file://${PLUGIN_DIST}`
  const workdir = mkdtempSync(join(tmpdir(), "opencode-gate3-workdir-"))
  const dataDir = mkdtempSync(join(tmpdir(), "opencode-gate3-data-"))
  let evidence = baseEvidence("BLOCKED", pluginUrl, dataDir, workdir)
  let server: Awaited<ReturnType<typeof createOpencode>>["server"] | undefined

  const apiKey = process.env.MEMORY_TENCENTDB_LLM_API_KEY
  if (!apiKey) {
    evidence.error = "PREREQUISITE: set MEMORY_TENCENTDB_LLM_API_KEY to a real LLM API key before running Gate 3."
    writeJson(VERDICT_FILE, evidence)
    console.error(`[gate3-runner] ${evidence.error}`)
    console.error(`[gate3-runner] evidence -> ${VERDICT_FILE}`)
    process.exit(2)
  }

  if (!existsSync(PLUGIN_DIST)) {
    evidence.error = `Plugin dist not found at ${PLUGIN_DIST}. Run 'cd opencode-plugin && bun run build' first.`
    writeJson(VERDICT_FILE, evidence)
    console.error(`[gate3-runner] ${evidence.error}`)
    process.exit(1)
  }

  process.env.MEMORY_TENCENTDB_DATA_DIR = dataDir

  try {
    const created = await createOpencode({
      timeout: 30_000,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      config: {
        plugin: [pluginUrl],
        permission: { edit: "deny", bash: "deny", webfetch: "deny" },
        tools: {},
      },
    })
    server = created.server

    const createdSession = await createSession(created.client, workdir)
    if (typeof createdSession !== "string") {
      evidence.details.rawSessionCreate = createdSession.raw
      evidence.details.blockerRawResponse = createdSession.raw
      evidence.error = createdSession.blocked
      writeJson(VERDICT_FILE, evidence)
      console.error(`[gate3-runner] ${createdSession.blocked}`)
      console.error(`[gate3-runner] evidence -> ${VERDICT_FILE}`)
      process.exit(1)
    }

    const sessionID = createdSession
    evidence.details.sessionID = sessionID
    evidence.details.sameWorkdirAndSessionID = true
    const rawPromptResults: unknown[] = []
    const setupAssistantTexts: string[] = []

    for (let i = 0; i < SETUP_TURNS.length; i++) {
      const sent = await sendPrompt(created.client, sessionID, workdir, SETUP_TURNS[i], `gate3-setup-user-${i + 1}`)
      rawPromptResults.push(sent.raw)
      setupAssistantTexts.push(sent.assistantText)
      evidence.details.setupTurnsSent = i + 1
    }

    const storage = await waitForStorage(dataDir, sessionID, workdir)
    evidence = {
      ...evidence,
      details: {
        ...evidence.details,
        ...storage,
        setupAssistantTexts,
        rawPromptResults,
      },
    }

    server.close()
    server = undefined

    const child = runRecallProcess({ sessionID, workdir, dataDir, pluginUrl })
    evidence.details.processBoundary = "separate-bun-process"
    evidence.details.recallAssistantText = child.assistantText
    evidence.details.recallContainsRaven = child.recallContainsRaven
    evidence.details.childError = child.error
    evidence.details.childRawPromptResult = child.rawPromptResult
    evidence.details.childRawMessagesResult = child.rawMessagesResult

    if (storage.jsonlLines >= 5 && storage.atomsCount >= 1 && storage.ravenAtomFound && child.recallContainsRaven) {
      evidence.verdict = "PASS"
    } else {
      evidence.verdict = "FAIL"
      evidence.error = [
        storage.jsonlLines < 5 ? `jsonlLines < 5 (${storage.jsonlLines})` : undefined,
        storage.atomsCount < 1 ? `atomsCount < 1 (${storage.atomsCount}); L1 extraction did not run or did not store records` : undefined,
        !storage.ravenAtomFound ? "ravenAtomFound=false" : undefined,
        !child.recallContainsRaven ? "recallContainsRaven=false" : undefined,
        child.error ? `recall child error: ${child.error}` : undefined,
      ].filter((item): item is string => typeof item === "string").join(" | ")
    }

    writeJson(VERDICT_FILE, evidence)
    console.error(`[gate3-runner] verdict evidence -> ${VERDICT_FILE}`)
    console.error(`[gate3-runner] Gate 3: ${evidence.verdict}`)
    console.log(JSON.stringify(evidence))
    process.exit(evidence.verdict === "PASS" ? 0 : 1)
  } catch (err) {
    const error = stringifyError(err)
    evidence.verdict = error.includes("sdk.session.create() returned no sessionID") ? "BLOCKED" : "FAIL"
    evidence.error = error
    if (evidence.details.sessionID) {
      const storage = readStorageSnapshot(dataDir, evidence.details.sessionID, workdir)
      evidence.details = { ...evidence.details, ...storage }
    }
    writeJson(VERDICT_FILE, evidence)
    console.error(`[gate3-runner] Gate 3: ${evidence.verdict}`)
    console.error(`[gate3-runner] ${error}`)
    console.log(JSON.stringify(evidence))
    process.exit(1)
  } finally {
    server?.close()
  }
}

if (process.argv[2] === "--recall-child") {
  const inputPath = process.argv[3]
  const outputPath = process.argv[4]
  if (!inputPath || !outputPath) {
    console.error("[gate3-runner] recall child requires input and output paths")
    process.exit(1)
  }
  const parsed: unknown = JSON.parse(readFileSync(inputPath, "utf-8"))
  if (!isRecord(parsed)) {
    console.error("[gate3-runner] recall child input was not a JSON object")
    process.exit(1)
  }
  const input: ChildInput = {
    sessionID: stringField(parsed, "sessionID") ?? "",
    workdir: stringField(parsed, "workdir") ?? "",
    dataDir: stringField(parsed, "dataDir") ?? "",
    pluginUrl: stringField(parsed, "pluginUrl") ?? "",
  }
  runRecallChild(input, outputPath)
} else {
  runMain().catch((err) => {
    const dataDir = mkdtempSync(join(tmpdir(), "opencode-gate3-fatal-data-"))
    const evidence = baseEvidence("BLOCKED", `file://${PLUGIN_DIST}`, dataDir, "")
    evidence.error = `FATAL: ${stringifyError(err)}`
    try {
      writeJson(VERDICT_FILE, evidence)
    } catch (writeErr) {
      console.warn(`[gate3-runner] evidence write warning: ${writeErr}`)
    }
    console.error(`[gate3-runner] ${evidence.error}`)
    process.exit(1)
  })
}
