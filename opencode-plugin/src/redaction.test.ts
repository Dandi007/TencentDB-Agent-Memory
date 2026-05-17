import { describe, expect, it } from "bun:test"
import { redactSecrets, redactSecretsWithCount } from "./redaction"

describe("redactSecrets", () => {
  describe("removes sk- pattern", () => {
    it("redacts an OpenAI-style API key", () => {
      const denyList = [/sk-[a-zA-Z0-9]{32,}/g]
      const input = "Authorization: Bearer sk-abc123def456ghi789jkl012mno345pq"
      const result = redactSecrets(input, denyList)
      expect(result).toBe("Authorization: Bearer [REDACTED]")
      expect(result).not.toContain("sk-abc")
    })

    it("redacts multiple sk- keys in the same text", () => {
      const denyList = [/sk-[a-zA-Z0-9]{32,}/g]
      const input =
        "key1=sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaabbbb key2=sk-ccccccccccccccccccccccccccccccccdddd"
      const result = redactSecrets(input, denyList)
      expect(result).toBe("key1=[REDACTED] key2=[REDACTED]")
    })
  })

  describe("non-matching text unchanged", () => {
    it("returns original text when no regex matches", () => {
      const denyList = [/sk-[a-zA-Z0-9]{32,}/g]
      const input = "This is a normal message about weather and lunch plans."
      const result = redactSecrets(input, denyList)
      expect(result).toBe(input)
    })

    it("returns original text when denyList is empty", () => {
      const result = redactSecrets("any text here", [])
      expect(result).toBe("any text here")
    })
  })

  describe("multiple deny-list patterns", () => {
    it("applies each pattern independently", () => {
      const denyList = [
        /sk-[a-zA-Z0-9]{32,}/g,
        /Bearer\s+\S+/gi,
      ]
      const input =
        "Auth: Bearer tokensecret123 and also sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaabbbb"
      const result = redactSecrets(input, denyList)
      expect(result).not.toContain("tokensecret123")
      expect(result).not.toContain("sk-aaaa")
      expect(result).toContain("[REDACTED]")
    })
  })

  describe("overlapping patterns", () => {
    it("merges overlapping spans into a single redaction", () => {
      const denyList = [/secret\d{3}/g, /cret0/g]
      const input = "prefix secret001 suffix"
      const result = redactSecrets(input, denyList)
      expect(result).toBe("prefix [REDACTED] suffix")
    })
  })
})

describe("redactSecretsWithCount", () => {
  it("returns zero count when nothing matches", () => {
    const denyList = [/sk-[a-zA-Z0-9]{32,}/g]
    const { text, count } = redactSecretsWithCount("clean text", denyList)
    expect(text).toBe("clean text")
    expect(count).toBe(0)
  })

  it("returns correct count for multiple matches", () => {
    const denyList = [/sk-[a-zA-Z0-9]{32,}/g]
    const input =
      "key1=sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaabbbb key2=sk-ccccccccccccccccccccccccccccccccdddd"
    const { text, count } = redactSecretsWithCount(input, denyList)
    expect(text).toBe("key1=[REDACTED] key2=[REDACTED]")
    expect(count).toBe(2)
  })

  it("returns count of 1 for overlapping patterns", () => {
    const denyList = [/secret\d{3}/g, /cret0/g]
    const { text, count } = redactSecretsWithCount("prefix secret001 suffix", denyList)
    expect(text).toBe("prefix [REDACTED] suffix")
    expect(count).toBe(1)
  })
})