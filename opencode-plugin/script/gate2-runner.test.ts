import { describe, expect, it } from "bun:test"

const source = await Bun.file(new URL("./gate2-runner.ts", import.meta.url)).text()

describe("gate2-runner contract", () => {
  it("enabled trial loads plugin with explicit options instead of a bare URL", () => {
    expect(source).toContain("llm: { apiKey:")
    expect(source).toContain("dataDir")
    expect(source).toContain("recall: { timeoutMs:")
    expect(source).toMatch(/const pluginSpecs = pluginMode === "enabled" \? \[\[pluginUrl,/)
    expect(source).toContain("plugin: pluginSpecs")
  })

  it("seeds sentinel memory into the enabled trial dataDir", () => {
    expect(source).toContain("seedSentinelMemory")
    expect(source).toContain("FAKE_MEMORY_SENTINEL_9f3c2b")
    expect(source).toContain("persona.md")
  })

  it("uses a neutral probe that should not trigger secret-safety refusal", () => {
    const promptMatch = source.match(/const PROBE_PROMPT =\n\s+"([^"]+)"/)
    expect(promptMatch?.[1]).toBeDefined()
    const prompt = promptMatch![1]
    expect(prompt.toLowerCase()).not.toContain("secret")
    expect(prompt.toLowerCase()).not.toContain("debugging code")
    expect(prompt).toContain("project recall marker")
  })
})
