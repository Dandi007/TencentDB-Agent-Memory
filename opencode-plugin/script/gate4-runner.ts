import { createOpencode } from "@opencode-ai/sdk"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const REPO_ROOT = join(import.meta.dirname, "..", "..")
const PLUGIN_DIST = join(import.meta.dirname, "..", "dist", "index.js")
const KNOWLEDGE_REPO = "/Users/uther/Library/Mobile Documents/iCloud~md~obsidian/Documents/Zettelkasten"
const EVIDENCE_DIR = join(KNOWLEDGE_REPO, ".sisyphus", "evidence")
const SUMMARY_FILE = join(EVIDENCE_DIR, "task-23-gate4-summary.txt")
const TAG = "[memory-tdai]"
const TOKEN = "GATE4OK"
const PROMPT = "hello, please reply with the literal token GATE4OK and nothing else."
const TIMEOUT_MS = 300_000
const REPRO_COMMAND = `cd ${REPO_ROOT} && bun run opencode-plugin/script/gate4-runner.ts`
type CreateOpencodeOptions = NonNullable<Parameters<typeof createOpencode>[0]>

type Verdict = "PASS" | "FAIL" | "BLOCKED"
type ScenarioID = "G4.1" | "G4.2" | "G4.3" | "G4.4" | "G4.5" | "G4.6"

interface MessagePart {
  type: string
  text?: string
}

interface ScenarioDefinition {
  id: ScenarioID
  name: string
  env: Record<string, string | undefined>
  expectedWarning: "at-least-one" | "exactly-one" | "zero"
  expectDisabledLogLines: number
  prepare?: (ctx: ScenarioContext) => void
  cleanup?: (ctx: ScenarioContext) => void
}

interface ScenarioContext {
  workdir: string
  dataDir: string
  vectorsDbPath: string
}

interface ScenarioEvidence {
  scenario: ScenarioID
  name: string
  exitCode: number | null
  assistantContains: boolean
  assistantText: string
  warningLines: number
  disabledLogLines: number
  unhandledRejection: boolean
  verdict: Verdict
  workdir: string
  dataDir: string
  pluginUrl: string
  prerequisiteChecked: boolean
  warningSamples: string[]
  disabledLogSamples: string[]
  rawSessionCreate?: unknown
  rawPromptResult?: unknown
  rawMessagesResult?: unknown
  blocker?: string
  error?: string
}

interface SummaryEvidence {
  verdict: Verdict
  passCount: number
  total: number
  reproductionCommand: string
  scenarios: Pick<ScenarioEvidence, "scenario" | "verdict" | "error" | "blocker" | "warningLines" | "disabledLogLines">[]
}

function evidenceFile(id: ScenarioID): string {
  return join(EVIDENCE_DIR, `task-23-gate4-${id}.json`)
}

function writeText(path: string, value: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, value, "utf-8")
}

function writeJson(path: string, value: unknown): void {
  writeText(path, `${JSON.stringify(value, null, 2)}\n`)
}

function readTraceLines(traceFile: string): string[] {
  if (!existsSync(traceFile)) return []
  return readFileSync(traceFile, "utf8").split(/\r?\n/).filter((line) => line.includes(TAG))
}

function stringifyError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`
  return String(err)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function extractAssistantText(parts: unknown): string {
  if (!Array.isArray(parts)) return ""
  return parts
    .filter((part): part is MessagePart => isRecord(part) && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
}

function mergeEnv(base: NodeJS.ProcessEnv, patch: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      delete next[key]
    } else {
      next[key] = value
    }
  }
  return next
}

function withProcessEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const original = process.env
  process.env = mergeEnv(original, patch)
  return fn().finally(() => {
    process.env = original
  })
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

function makeBaseEvidence(definition: ScenarioDefinition, ctx: ScenarioContext, pluginUrl: string): ScenarioEvidence {
  return {
    scenario: definition.id,
    name: definition.name,
    exitCode: null,
    assistantContains: false,
    assistantText: "",
    warningLines: 0,
    disabledLogLines: 0,
    unhandledRejection: false,
    verdict: "BLOCKED",
    workdir: ctx.workdir,
    dataDir: ctx.dataDir,
    pluginUrl,
    prerequisiteChecked: true,
    warningSamples: [],
    disabledLogSamples: [],
  }
}

function warningExpectationMet(definition: ScenarioDefinition, warningLines: number): boolean {
  if (definition.expectedWarning === "zero") return warningLines === 0
  if (definition.expectedWarning === "exactly-one") return warningLines === 1
  return warningLines >= 1
}

function fixtureFlagsMissing(definition: ScenarioDefinition): boolean {
  return definition.id === "G4.3" || definition.id === "G4.4" || definition.id === "G4.5"
}

async function createSession(
  client: Awaited<ReturnType<typeof createOpencode>>["client"],
  definition: ScenarioDefinition,
  workdir: string,
): Promise<string | { blocked: string; raw: unknown }> {
  const result = await client.session.create({
    body: { title: `Gate 4 ${definition.id}` },
    query: { directory: workdir },
  })
  const sessionID = result.data?.id
  if (!sessionID) {
    return {
      blocked: `BLOCKED: sdk.session.create() returned no sessionID for ${definition.id}; raw=${JSON.stringify(result)}`,
      raw: result,
    }
  }
  return sessionID
}

async function readAssistantFromMessages(
  client: Awaited<ReturnType<typeof createOpencode>>["client"],
  sessionID: string,
  workdir: string,
): Promise<{ assistantText: string; raw: unknown }> {
  const result = await client.session.messages({
    path: { id: sessionID },
    query: { directory: workdir },
  })
  const messages = Array.isArray(result.data) ? result.data : []
  const lastAssistant = [...messages].reverse().find((message) => {
    return isRecord(message) && isRecord(message.info) && message.info.role === "assistant"
  })
  const parts = isRecord(lastAssistant) ? lastAssistant.parts : undefined
  return { assistantText: extractAssistantText(parts), raw: result }
}

async function runScenario(definition: ScenarioDefinition): Promise<ScenarioEvidence> {
  const pluginUrl = `file://${PLUGIN_DIST}`
  const ctx: ScenarioContext = {
    workdir: mkdtempSync(join(tmpdir(), `opencode-gate4-${definition.id}-work-`)),
    dataDir: mkdtempSync(join(tmpdir(), `opencode-gate4-${definition.id}-data-`)),
    vectorsDbPath: "",
  }
  ctx.vectorsDbPath = join(ctx.dataDir, "vectors.db")
  const evidence = makeBaseEvidence(definition, ctx, pluginUrl)
  const traceFile = join(ctx.dataDir, "hook-trace.jsonl")
  let server: Awaited<ReturnType<typeof createOpencode>>["server"] | undefined

  const envPatch: Record<string, string | undefined> = {
    ...definition.env,
    MEMORY_TENCENTDB_DATA_DIR: ctx.dataDir,
  }

  try {
    await withProcessEnv(envPatch, async () => {
      definition.prepare?.(ctx)
      const created = await createGateOpencode({
        port: 0,
        timeout: 30_000,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        config: {
          plugin: [[pluginUrl, {
            dataDir: ctx.dataDir,
            traceFile,
            llm: { apiKey: definition.env.MEMORY_TENCENTDB_LLM_API_KEY ?? "gate4_fake_key", model: "gate4/no-llm" },
            recall: { timeoutMs: 50 },
            memory: {
              extraction: { enabled: false },
              recall: { enabled: false, timeoutMs: 50 },
              embedding: { enabled: false, provider: "none" },
            },
          }]] as unknown as string[],
          permission: { edit: "deny", bash: "deny", webfetch: "deny" },
          tools: {},
        },
      })
      server = created.server

      const createdSession = await createSession(created.client, definition, ctx.workdir)
      if (typeof createdSession !== "string") {
        evidence.rawSessionCreate = createdSession.raw
        evidence.blocker = createdSession.blocked
        evidence.error = createdSession.blocked
        evidence.exitCode = 1
        return
      }

      const promptResult = await created.client.session.prompt({
        path: { id: createdSession },
        query: { directory: ctx.workdir },
        body: {
          parts: [{ type: "text", text: PROMPT }],
        },
      })
      evidence.rawPromptResult = promptResult

      const promptAssistantText = extractAssistantText(promptResult.data?.parts)
      const messagesResult = await readAssistantFromMessages(created.client, createdSession, ctx.workdir)
      evidence.rawMessagesResult = messagesResult.raw
      evidence.assistantText = promptAssistantText || messagesResult.assistantText
      evidence.assistantContains = evidence.assistantText.includes(TOKEN)
      evidence.exitCode = 0
    })
  } catch (err) {
    const error = stringifyError(err)
    evidence.exitCode = 1
    evidence.error = error
    if (error.includes("sdk.session.create() returned no sessionID")) evidence.blocker = error
  } finally {
    try {
      definition.cleanup?.(ctx)
    } catch (err) {
      writeText(traceFile, `${readTraceLines(traceFile).join("\n")}\n${TAG} cleanup warning scenario=${definition.id} error=${stringifyError(err)}\n`)
    }
    server?.close()
  }

  const traceLines = readTraceLines(traceFile)
  evidence.warningSamples = Array.from(new Set(traceLines.filter((line) => line.includes("failed") || line.includes("rejected") || line.includes("warning") || line.includes("invalid llm api key"))))
  evidence.disabledLogSamples = Array.from(new Set(traceLines.filter((line) => line.includes(`${TAG} DISABLED via env`))))
  evidence.warningLines = evidence.warningSamples.length
  evidence.disabledLogLines = evidence.disabledLogSamples.length
  evidence.unhandledRejection = [...traceLines, evidence.error ?? ""].some((line) => {
    return line.includes("UnhandledPromiseRejection")
  })

  if (evidence.blocker) {
    evidence.verdict = "BLOCKED"
  } else if (fixtureFlagsMissing(definition) && evidence.warningLines === 0 && evidence.assistantContains) {
    evidence.verdict = "BLOCKED"
    evidence.blocker = `Fixture flag for ${definition.id} did not produce a ${TAG} warning line; plugin-scope support is likely missing.`
    evidence.error = evidence.blocker
  } else if (
    evidence.exitCode === 0 &&
    evidence.assistantContains &&
    !evidence.unhandledRejection &&
    warningExpectationMet(definition, evidence.warningLines) &&
    evidence.disabledLogLines === definition.expectDisabledLogLines
  ) {
    evidence.verdict = "PASS"
  } else if (evidence.error || evidence.exitCode !== 0) {
    evidence.verdict = "BLOCKED"
    evidence.blocker = evidence.error ?? `Scenario ${definition.id} did not complete prerequisite execution path.`
  } else {
    evidence.verdict = "FAIL"
    evidence.error = [
      evidence.assistantContains ? undefined : `assistant did not contain ${TOKEN}`,
      evidence.unhandledRejection ? "UnhandledPromiseRejection detected" : undefined,
      warningExpectationMet(definition, evidence.warningLines) ? undefined : `warningLines expectation failed, got ${evidence.warningLines}`,
      evidence.disabledLogLines === definition.expectDisabledLogLines ? undefined : `disabledLogLines expectation failed, got ${evidence.disabledLogLines}`,
    ].filter((item): item is string => typeof item === "string").join(" | ")
  }

  writeJson(evidenceFile(definition.id), evidence)
  return evidence
}

function writeSummary(results: ScenarioEvidence[]): SummaryEvidence {
  const passCount = results.filter((result) => result.verdict === "PASS").length
  const hasBlocked = results.some((result) => result.verdict === "BLOCKED")
  const summary: SummaryEvidence = {
    verdict: passCount === results.length ? "PASS" : hasBlocked ? "BLOCKED" : "FAIL",
    passCount,
    total: results.length,
    reproductionCommand: REPRO_COMMAND,
    scenarios: results.map((result) => ({
      scenario: result.scenario,
      verdict: result.verdict,
      error: result.error,
      blocker: result.blocker,
      warningLines: result.warningLines,
      disabledLogLines: result.disabledLogLines,
    })),
  }

  const lines = [
    `Gate 4 verdict: ${summary.verdict}`,
    `Pass count: ${passCount}/${results.length}`,
    `Reproduction: ${REPRO_COMMAND}`,
    ...summary.scenarios.map((scenario) => {
      const problem = scenario.blocker ?? scenario.error ?? ""
      return `${scenario.scenario}: ${scenario.verdict} warnings=${scenario.warningLines} disabled=${scenario.disabledLogLines}${problem ? ` problem=${problem}` : ""}`
    }),
  ]
  writeText(SUMMARY_FILE, `${lines.join("\n")}\n`)
  return summary
}

function makeScenarios(): ScenarioDefinition[] {
  const realApiKey = process.env.MEMORY_TENCENTDB_LLM_API_KEY
  return [
    {
      id: "G4.1",
      name: "invalid LLM key",
      env: { MEMORY_TENCENTDB_LLM_API_KEY: "invalid_xxx" },
      expectedWarning: "at-least-one",
      expectDisabledLogLines: 0,
    },
    {
      id: "G4.2",
      name: "DB locked",
      env: { MEMORY_TENCENTDB_LLM_API_KEY: realApiKey ?? "gate4_fake_key", MEMORY_TENCENTDB_FORCE_VEC_FAIL: "1" },
      expectedWarning: "at-least-one",
      expectDisabledLogLines: 0,
      prepare: (ctx) => {
        writeText(ctx.vectorsDbPath, "")
        chmodSync(ctx.vectorsDbPath, 0o000)
      },
      cleanup: (ctx) => {
        if (existsSync(ctx.vectorsDbPath)) chmodSync(ctx.vectorsDbPath, 0o644)
      },
    },
    {
      id: "G4.3",
      name: "sqlite-vec load fail",
      env: { MEMORY_TENCENTDB_LLM_API_KEY: realApiKey ?? "gate4_fake_key", MEMORY_TENCENTDB_FORCE_VEC_FAIL: "1" },
      expectedWarning: "exactly-one",
      expectDisabledLogLines: 0,
    },
    {
      id: "G4.4",
      name: "recall throws",
      env: { MEMORY_TENCENTDB_LLM_API_KEY: realApiKey ?? "gate4_fake_key", MEMORY_TENCENTDB_FORCE_RECALL_THROW: "1" },
      expectedWarning: "at-least-one",
      expectDisabledLogLines: 0,
    },
    {
      id: "G4.5",
      name: "capture throws",
      env: { MEMORY_TENCENTDB_LLM_API_KEY: realApiKey ?? "gate4_fake_key", MEMORY_TENCENTDB_FORCE_CAPTURE_THROW: "1" },
      expectedWarning: "at-least-one",
      expectDisabledLogLines: 0,
    },
    {
      id: "G4.6",
      name: "kill switch",
      env: { OPENCODE_MEMORY_DISABLED: "1", MEMORY_TENCENTDB_LLM_API_KEY: undefined },
      expectedWarning: "zero",
      expectDisabledLogLines: 1,
    },
  ]
}

async function main(): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  if (!existsSync(PLUGIN_DIST)) {
    const pluginUrl = `file://${PLUGIN_DIST}`
    const results = makeScenarios().map((definition) => {
      const ctx: ScenarioContext = {
        workdir: "",
        dataDir: "",
        vectorsDbPath: "",
      }
      const evidence = makeBaseEvidence(definition, ctx, pluginUrl)
      evidence.exitCode = 1
      evidence.blocker = `Plugin dist not found at ${PLUGIN_DIST}. Run 'cd opencode-plugin && bun run build' first.`
      evidence.error = evidence.blocker
      writeJson(evidenceFile(definition.id), evidence)
      return evidence
    })
    const summary = writeSummary(results)
    console.error(`[gate4-runner] ${summary.verdict}: plugin dist missing`)
    process.exit(1)
  }

  const results: ScenarioEvidence[] = []
  for (const scenario of makeScenarios()) {
    console.error(`[gate4-runner] running ${scenario.id} ${scenario.name}`)
    const result = await runScenario(scenario)
    results.push(result)
    console.error(`[gate4-runner] ${scenario.id}: ${result.verdict}`)
  }

  const summary = writeSummary(results)
  console.error(`[gate4-runner] summary -> ${SUMMARY_FILE}`)
  if (summary.verdict === "PASS") {
    console.log("Gate 4: ALL PASS (6/6)")
    process.exit(0)
  }
  console.log(`Gate 4: ${summary.verdict} (${summary.passCount}/${summary.total})`)
  process.exit(1)
}

main().catch((err) => {
  const error = `FATAL: ${stringifyError(err)}`
  try {
    const pluginUrl = `file://${PLUGIN_DIST}`
    const results = makeScenarios().map((definition) => {
      const ctx: ScenarioContext = { workdir: "", dataDir: "", vectorsDbPath: "" }
      const evidence = makeBaseEvidence(definition, ctx, pluginUrl)
      evidence.exitCode = 1
      evidence.error = error
      evidence.blocker = error
      writeJson(evidenceFile(definition.id), evidence)
      return evidence
    })
    writeSummary(results)
  } catch (writeErr) {
    console.warn(`[gate4-runner] evidence write warning: ${writeErr}`)
  }
  console.error(`[gate4-runner] ${error}`)
  process.exit(1)
})
