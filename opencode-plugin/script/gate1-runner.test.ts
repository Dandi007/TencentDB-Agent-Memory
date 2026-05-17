import { describe, expect, it } from "bun:test"

const source = await Bun.file(new URL("./gate1-runner.ts", import.meta.url)).text()

describe("gate1-runner contract", () => {
  it("loads plugin with explicit options instead of a bare URL", () => {
    expect(source).toContain("llm: { apiKey:")
    expect(source).toContain("dataDir")
    expect(source).toContain("traceFile")
    expect(source).toContain("recall: { timeoutMs:")
    expect(source).toMatch(/const pluginSpecs = \[\[pluginUrl,/)
    expect(source).toContain("plugin: pluginSpecs")
  })

  it("reads hook trace from plugin trace file instead of parent console monkeypatch", () => {
    expect(source).toContain("readFileSync(traceFile")
    expect(source).toContain("const traceFile = join(dataDir")
    expect(source).toContain("traceFile,")
    expect(source).not.toContain("console.info =")
  })

  it("subscribes to events before sending the prompt", () => {
    const subscribeIndex = source.indexOf("client.event.subscribe")
    const promptIndex = source.indexOf("client.session.prompt")

    expect(subscribeIndex).toBeGreaterThan(-1)
    expect(promptIndex).toBeGreaterThan(-1)
    expect(subscribeIndex).toBeLessThan(promptIndex)
  })

  it("starts consuming the event stream before sending the prompt", () => {
    const eventLoopIndex = source.indexOf("const eventLoop =")
    const promptIndex = source.indexOf("client.session.prompt")
    const awaitEventLoopIndex = source.indexOf("await eventLoop\n")

    expect(eventLoopIndex).toBeGreaterThan(-1)
    expect(promptIndex).toBeGreaterThan(-1)
    expect(awaitEventLoopIndex).toBeGreaterThan(-1)
    expect(eventLoopIndex).toBeLessThan(promptIndex)
    expect(promptIndex).toBeLessThan(awaitEventLoopIndex)
  })
})
