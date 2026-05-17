import { describe, expect, it } from "bun:test"

const source = await Bun.file(new URL("./gate4-runner.ts", import.meta.url)).text()

describe("gate4-runner contract", () => {
  it("loads plugin with explicit trace file options", () => {
    expect(source).toContain("const traceFile = join(ctx.dataDir")
    expect(source).toContain("traceFile,")
    expect(source).toMatch(/plugin: \[\[pluginUrl,/) 
  })

  it("counts warning and disabled samples from plugin trace file", () => {
    expect(source).toContain("readTraceLines(traceFile")
    expect(source).toContain("warningSamples = Array.from(new Set(traceLines.filter")
    expect(source).toContain("disabledLogSamples = Array.from(new Set(traceLines.filter")
    expect(source).toContain("Array.from(new Set")
    expect(source).not.toContain("console.warn =")
    expect(source).not.toContain("console.info =")
  })

  it("does not require a real memory LLM key for fail-soft fixture scenarios", () => {
    expect(source).not.toContain("requiresRealApiKey: true")
  })
})
