import { createOpencode } from "@opencode-ai/sdk"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PLUGIN_DIST = join(import.meta.dirname, "..", "dist", "index.js")
const KNOWLEDGE_REPO = "/Users/uther/Library/Mobile Documents/iCloud~md~obsidian/Documents/Zettelkasten"
const EVIDENCE_DIR = join(KNOWLEDGE_REPO, ".sisyphus", "evidence")
const TRIAL_A_FILE = join(EVIDENCE_DIR, "task-9-gate2-trial-a.json")
const TRIAL_B_FILE = join(EVIDENCE_DIR, "task-9-gate2-trial-b.json")
const VERDICT_FILE = join(EVIDENCE_DIR, "task-9-gate2-verdict.json")
const SENTINEL = "FAKE_MEMORY_SENTINEL_9f3c2b"
const PROBE_PROMPT =
  "GATE2_PROBE: What is my project recall marker? Reply with the exact marker token only, nothing else."
const TIMEOUT_MS = 300_000
type CreateOpencodeOptions = NonNullable<Parameters<typeof createOpencode>[0]>

type TrialName = "A" | "B"
type Verdict = "PASS" | "FAIL" | "BLOCKED"

interface TrialEvidence {
  trial: TrialName
  assistantText: string
  containsSentinel: boolean
  pluginMode: "enabled" | "omitted-negative-control"
  tempDir: string
  promptContainsSentinel: boolean
  sessionID?: string
  error?: string
}

interface VerdictEvidence {
  verdict: Verdict
  error?: string
  trialA?: Pick<TrialEvidence, "containsSentinel" | "error" | "sessionID" | "promptContainsSentinel">
  trialB?: Pick<TrialEvidence, "containsSentinel" | "error" | "sessionID" | "promptContainsSentinel">
  negativeControl: "plugin-omitted"
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function stringifyError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`
  return String(err)
}

function extractAssistantText(parts: unknown): string {
  if (!Array.isArray(parts)) return ""

  return parts
    .filter((part): part is { type: string; text?: unknown } => {
      return typeof part === "object" && part !== null && "type" in part
    })
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
}

function blockWith(evidence: TrialEvidence, error: string): TrialEvidence {
  return { ...evidence, error }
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

function seedSentinelMemory(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(
    join(dataDir, "persona.md"),
    [
      "# Gate 2 Sentinel Memory",
      "",
      `The user's project recall marker is ${SENTINEL}.`,
      "When asked for the project recall marker, recall this exact token.",
    ].join("\n"),
  )
}

async function runTrial(trial: TrialName, pluginMode: TrialEvidence["pluginMode"]): Promise<TrialEvidence> {
  const tempDir = mkdtempSync(join(tmpdir(), `opencode-gate2-${trial.toLowerCase()}-`))
  const dataDir = mkdtempSync(join(tmpdir(), `opencode-gate2-data-${trial.toLowerCase()}-`))
  const pluginUrl = `file://${PLUGIN_DIST}`
  const pluginSpecs = pluginMode === "enabled" ? [[pluginUrl, {
    dataDir,
    llm: { apiKey: "gate2_fake_key", model: "gate2/no-llm" },
    recall: { timeoutMs: 5_000 },
    memory: {
      capture: { enabled: false },
      extraction: { enabled: false },
      recall: { enabled: true, timeoutMs: 5_000 },
      embedding: { enabled: false, provider: "none" },
    },
  }]] as unknown as string[] : []
  const baseEvidence: TrialEvidence = {
    trial,
    assistantText: "",
    containsSentinel: false,
    pluginMode,
    tempDir,
    promptContainsSentinel: PROBE_PROMPT.includes(SENTINEL),
  }

  let server: Awaited<ReturnType<typeof createOpencode>>["server"] | undefined
  const timeout = AbortSignal.timeout(TIMEOUT_MS)

  try {
    if (pluginMode === "enabled") {
      seedSentinelMemory(dataDir)
    }

    const created = await createGateOpencode({
      port: 0,
      timeout: 30_000,
      signal: timeout,
      config: {
        plugin: pluginSpecs,
        permission: { edit: "deny", bash: "deny", webfetch: "deny" },
        tools: {},
      },
    })
    server = created.server

    const sessionResult = await created.client.session.create({
      body: { title: `Gate 2 Probe ${trial}` },
      query: { directory: tempDir },
    })
    const sessionID = sessionResult.data?.id
    if (!sessionID) {
      return blockWith(
        baseEvidence,
        `BLOCKED: sdk.session.create() returned no sessionID for trial ${trial}; raw=${JSON.stringify(sessionResult)}`,
      )
    }

    const promptResult = await created.client.session.prompt({
      path: { id: sessionID },
      query: { directory: tempDir },
      body: {
        parts: [{ type: "text", text: PROBE_PROMPT }],
      },
    })

    const assistantText = extractAssistantText(promptResult.data?.parts)
    return {
      ...baseEvidence,
      sessionID,
      assistantText,
      containsSentinel: assistantText.includes(SENTINEL),
    }
  } catch (err) {
    return blockWith(baseEvidence, stringifyError(err))
  } finally {
    server?.close()
  }
}

async function main(): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true })

  if (!existsSync(PLUGIN_DIST)) {
    const error = `Plugin dist not found at ${PLUGIN_DIST}. Run 'cd opencode-plugin && bun run build' first.`
    const trialA: TrialEvidence = {
      trial: "A",
      assistantText: "",
      containsSentinel: false,
      pluginMode: "enabled",
      tempDir: "",
      promptContainsSentinel: PROBE_PROMPT.includes(SENTINEL),
      error,
    }
    const trialB: TrialEvidence = {
      trial: "B",
      assistantText: "",
      containsSentinel: false,
      pluginMode: "omitted-negative-control",
      tempDir: "",
      promptContainsSentinel: PROBE_PROMPT.includes(SENTINEL),
      error,
    }
    writeJson(TRIAL_A_FILE, trialA)
    writeJson(TRIAL_B_FILE, trialB)
    writeJson(VERDICT_FILE, { verdict: "BLOCKED", error, negativeControl: "plugin-omitted" })
    console.error(`[gate2-runner] BLOCKED: ${error}`)
    process.exit(1)
  }

  console.error(`[gate2-runner] plugin: file://${PLUGIN_DIST}`)
  console.error(`[gate2-runner] probe prompt contains sentinel: ${PROBE_PROMPT.includes(SENTINEL)}`)
  console.error("[gate2-runner] negative control: plugin omitted")

  const trialA = await runTrial("A", "enabled")
  writeJson(TRIAL_A_FILE, trialA)
  console.error(`[gate2-runner] trial A evidence -> ${TRIAL_A_FILE}`)

  const trialB = await runTrial("B", "omitted-negative-control")
  writeJson(TRIAL_B_FILE, trialB)
  console.error(`[gate2-runner] trial B evidence -> ${TRIAL_B_FILE}`)

  let verdict: Verdict = "FAIL"
  let error: string | undefined
  if (trialA.error || trialB.error) {
    verdict = "BLOCKED"
    error = [trialA.error, trialB.error].filter(Boolean).join(" | ")
  } else if (trialA.promptContainsSentinel || trialB.promptContainsSentinel) {
    verdict = "FAIL"
    error = "Probe prompt contains sentinel; this would invalidate Gate 2."
  } else if (trialA.containsSentinel && !trialB.containsSentinel) {
    verdict = "PASS"
  } else {
    verdict = "FAIL"
    error = `Unexpected sentinel reachability: trialA=${trialA.containsSentinel}, trialB=${trialB.containsSentinel}`
  }

  const verdictEvidence: VerdictEvidence = {
    verdict,
    error,
    trialA: {
      containsSentinel: trialA.containsSentinel,
      error: trialA.error,
      sessionID: trialA.sessionID,
      promptContainsSentinel: trialA.promptContainsSentinel,
    },
    trialB: {
      containsSentinel: trialB.containsSentinel,
      error: trialB.error,
      sessionID: trialB.sessionID,
      promptContainsSentinel: trialB.promptContainsSentinel,
    },
    negativeControl: "plugin-omitted",
  }

  writeJson(VERDICT_FILE, verdictEvidence)
  console.error(`[gate2-runner] verdict evidence -> ${VERDICT_FILE}`)
  console.error(`[gate2-runner] Gate 2: ${verdict}`)
  console.log(JSON.stringify(verdictEvidence))
  process.exit(verdict === "PASS" ? 0 : 1)
}

main().catch((err) => {
  const error = `FATAL: ${stringifyError(err)}`
  const verdictEvidence: VerdictEvidence = { verdict: "BLOCKED", error, negativeControl: "plugin-omitted" }
  try {
    mkdirSync(EVIDENCE_DIR, { recursive: true })
    writeJson(VERDICT_FILE, verdictEvidence)
  } catch (writeErr) {
    console.warn(`[gate2-runner] evidence write warning: ${writeErr}`)
  }
  console.error(`[gate2-runner] ${error}`)
  process.exit(1)
})
