import { describe, expect, it, afterEach } from "bun:test";
import { resolvePluginConfig } from "./plugin-config";
import { redactSecrets } from "./redaction";

const ENV_KEYS = [
  "OPENCODE_MEMORY_DISABLED",
  "MEMORY_TENCENTDB_LLM_API_KEY",
  "MEMORY_TENCENTDB_LLM_BASE_URL",
  "MEMORY_TENCENTDB_LLM_MODEL",
  "MEMORY_TENCENTDB_DATA_DIR",
] as const;

function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}

afterEach(clearEnv);

describe("resolvePluginConfig", () => {
  describe("defaults", () => {
    it("applies all defaults when options is empty", () => {
      const cfg = resolvePluginConfig({ llm: { apiKey: "sk-test" } });
      expect(cfg.dataDir).toBe("~/.opencode/state/memory-tencentdb");
      expect(cfg.disabled).toBe(false);
      expect(cfg.llm.model).toBe("openai/gpt-5.4-mini-fast");
      expect(cfg.llm.timeoutMs).toBe(120000);
      expect(cfg.recall.timeoutMs).toBe(500);
      expect(cfg.sessionScope).toBe("session");
      expect(cfg.telemetry).toBe(false);
      expect(cfg.memory).toEqual({});
      console.info("pass: defaults applied");
    });

    it("applies defaults when options is undefined", () => {
      process.env.MEMORY_TENCENTDB_LLM_API_KEY = "sk-env-default";
      const cfg = resolvePluginConfig(undefined);
      expect(cfg.disabled).toBe(false);
      expect(cfg.llm.model).toBe("openai/gpt-5.4-mini-fast");
      console.info("pass: defaults from undefined");
    });
  });

  describe("env priority", () => {
    it("env apiKey wins over options", () => {
      process.env.MEMORY_TENCENTDB_LLM_API_KEY = "env-key-123";
      const cfg = resolvePluginConfig({
        llm: { apiKey: "opt-key-456" },
      });
      expect(cfg.llm.apiKey).toBe("env-key-123");
      console.info("pass: env apiKey wins over options");
    });

    it("env baseUrl wins over options", () => {
      process.env.MEMORY_TENCENTDB_LLM_BASE_URL = "https://env.example.com";
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test", baseUrl: "https://opt.example.com" },
      });
      expect(cfg.llm.baseUrl).toBe("https://env.example.com");
      console.info("pass: env baseUrl wins over options");
    });

    it("env model wins over options", () => {
      process.env.MEMORY_TENCENTDB_LLM_MODEL = "env/model";
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test", model: "opt/model" },
      });
      expect(cfg.llm.model).toBe("env/model");
      console.info("pass: env model wins over options");
    });

    it("env dataDir wins over options", () => {
      process.env.MEMORY_TENCENTDB_DATA_DIR = "/env/data/dir";
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
        dataDir: "/opt/data/dir",
      });
      expect(cfg.dataDir).toBe("/env/data/dir");
      console.info("pass: env dataDir wins over options");
    });

    it("OPENCODE_MEMORY_DISABLED=1 forces disabled=true", () => {
      process.env.OPENCODE_MEMORY_DISABLED = "1";
      const cfg = resolvePluginConfig({ disabled: false });
      expect(cfg.disabled).toBe(true);
      console.info("pass: OPENCODE_MEMORY_DISABLED forces disabled");
    });

    it("OPENCODE_MEMORY_DISABLED=0 does not force disabled", () => {
      process.env.OPENCODE_MEMORY_DISABLED = "0";
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
        disabled: false,
      });
      expect(cfg.disabled).toBe(false);
      console.info("pass: OPENCODE_MEMORY_DISABLED=0 no force");
    });
  });

  describe("kill switch", () => {
    it("disabled bypasses apiKey check", () => {
      process.env.OPENCODE_MEMORY_DISABLED = "1";
      const cfg = resolvePluginConfig({});
      expect(cfg.disabled).toBe(true);
      expect(cfg.llm.apiKey).toBeUndefined();
      console.info("pass: disabled bypasses apiKey check");
    });

    it("disabled=true in options also bypasses apiKey check", () => {
      const cfg = resolvePluginConfig({ disabled: true });
      expect(cfg.disabled).toBe(true);
      expect(cfg.llm.apiKey).toBeUndefined();
      console.info("pass: disabled in options bypasses apiKey");
    });
  });

  describe("strict schema", () => {
    it("rejects unknown option keys", () => {
      expect(() =>
        resolvePluginConfig({ unknownKey: "bad" }),
      ).toThrow();
      console.info("pass: rejects unknown keys");
    });

    it("rejects unknown nested keys", () => {
      expect(() =>
        resolvePluginConfig({ llm: { unknownNested: "bad" } }),
      ).toThrow();
      console.info("pass: rejects unknown nested keys");
    });
  });

  describe("apiKey validation", () => {
    it("throws when disabled=false and apiKey is missing", () => {
      expect(() => resolvePluginConfig({ disabled: false })).toThrow(
        "MEMORY_TENCENTDB_LLM_API_KEY",
      );
      console.info("pass: throws on missing apiKey");
    });

    it("throws when disabled=false and apiKey is empty string", () => {
      expect(() =>
        resolvePluginConfig({ disabled: false, llm: { apiKey: "" } }),
      ).toThrow("MEMORY_TENCENTDB_LLM_API_KEY");
      console.info("pass: throws on empty apiKey");
    });

    it("does not throw when apiKey is provided via options", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-valid-key" },
      });
      expect(cfg.llm.apiKey).toBe("sk-valid-key");
      console.info("pass: valid apiKey accepted");
    });

    it("does not throw when apiKey is provided via env", () => {
      process.env.MEMORY_TENCENTDB_LLM_API_KEY = "sk-env-key";
      const cfg = resolvePluginConfig({});
      expect(cfg.llm.apiKey).toBe("sk-env-key");
      console.info("pass: env apiKey accepted");
    });
  });

  describe("sessionScope", () => {
    it("defaults to session", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      expect(cfg.sessionScope).toBe("session");
      console.info("pass: sessionScope defaults to session");
    });

    it("accepts project", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
        sessionScope: "project",
      });
      expect(cfg.sessionScope).toBe("project");
      console.info("pass: sessionScope accepts project");
    });

    it("rejects workspace", () => {
      expect(() =>
        resolvePluginConfig({
          llm: { apiKey: "sk-test" },
          sessionScope: "workspace",
        }),
      ).toThrow();
      console.info("pass: sessionScope rejects workspace");
    });
  });

  describe("memory passthrough", () => {
    it("defaults to empty object", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      expect(cfg.memory).toEqual({});
      console.info("pass: memory defaults to empty object");
    });

    it("preserves arbitrary memory values", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
        memory: { customKey: "customValue", nested: { a: 1, b: [2, 3] } },
      });
      expect(cfg.memory).toEqual({
        customKey: "customValue",
        nested: { a: 1, b: [2, 3] },
      });
      console.info("pass: memory preserves arbitrary values");
    });
  });

  describe("telemetry", () => {
    it("defaults to false", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      expect(cfg.telemetry).toBe(false);
      console.info("pass: telemetry defaults to false");
    });

    it("can be set to true", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
        telemetry: true,
      });
      expect(cfg.telemetry).toBe(true);
      console.info("pass: telemetry can be true");
    });
  });

  describe("redaction deny-list", () => {
    it("includes default deny-list patterns as RegExp[]", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      expect(Array.isArray(cfg.redaction.denyList)).toBe(true);
      expect(cfg.redaction.denyList.length).toBeGreaterThanOrEqual(1);
      for (const re of cfg.redaction.denyList) {
        expect(re).toBeInstanceOf(RegExp);
      }
      console.info("pass: denyList is RegExp[]");
    });

    it("redactSecrets removes sk- pattern", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      const input = "key: sk-abc123def456ghi789jkl012mno345pq67890";
      const result = redactSecrets(input, cfg.redaction.denyList);
      expect(result).not.toContain("sk-abc");
      expect(result).toContain("[REDACTED]");
      console.info("pass: redactSecrets removes sk- pattern");
    });

    it("redactSecrets removes sk- with exactly 20 chars", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      const input = "key: sk-abcdefghij1234567890";
      const result = redactSecrets(input, cfg.redaction.denyList);
      expect(result).not.toContain("sk-abc");
      expect(result).toContain("[REDACTED]");
      console.info("pass: redactSecrets removes sk- 20 chars");
    });

    it("redactSecrets removes api_key: prefix", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      const input = "api_key: my-secret-123";
      const result = redactSecrets(input, cfg.redaction.denyList);
      expect(result).not.toContain("api_key:");
      expect(result).toContain("[REDACTED]");
      console.info("pass: redactSecrets removes api_key prefix");
    });

    it("redactSecrets removes Bearer: prefix", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      const input = "Authorization: Bearer: tokensecret";
      const result = redactSecrets(input, cfg.redaction.denyList);
      expect(result).not.toContain("Bearer:");
      expect(result).toContain("[REDACTED]");
      console.info("pass: redactSecrets removes Bearer prefix");
    });

    it("redactSecrets removes /etc/passwd path", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      const input = "found file at /etc/passwd with content";
      const result = redactSecrets(input, cfg.redaction.denyList);
      expect(result).not.toContain("/etc/passwd");
      expect(result).toContain("[REDACTED]");
      console.info("pass: redactSecrets removes /etc/passwd");
    });

    it("redactSecrets removes .ssh/id_rsa path", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      const input = "key loaded from ~/.ssh/id_rsa successfully";
      const result = redactSecrets(input, cfg.redaction.denyList);
      expect(result).not.toContain(".ssh/id_rsa");
      expect(result).toContain("[REDACTED]");
      console.info("pass: redactSecrets removes .ssh/id_rsa");
    });

    it("redactSecrets removes .aws/credentials path", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      const input = "config from ~/.aws/credentials loaded";
      const result = redactSecrets(input, cfg.redaction.denyList);
      expect(result).not.toContain(".aws/credentials");
      expect(result).toContain("[REDACTED]");
      console.info("pass: redactSecrets removes .aws/credentials");
    });

    it("redactSecrets removes .kube/config path", () => {
      const cfg = resolvePluginConfig({
        llm: { apiKey: "sk-test" },
      });
      const input = "kubeconfig at ~/.kube/config is valid";
      const result = redactSecrets(input, cfg.redaction.denyList);
      expect(result).not.toContain(".kube/config");
      expect(result).toContain("[REDACTED]");
      console.info("pass: redactSecrets removes .kube/config");
    });
  });

  describe("option overrides", () => {
    it("options override defaults when no env set", () => {
      const cfg = resolvePluginConfig({
        dataDir: "/custom/data",
        llm: { apiKey: "sk-test", model: "custom/model", timeoutMs: 999 },
        recall: { timeoutMs: 123 },
        sessionScope: "project",
        telemetry: true,
        memory: { foo: "bar" },
      });
      expect(cfg.dataDir).toBe("/custom/data");
      expect(cfg.llm.model).toBe("custom/model");
      expect(cfg.llm.timeoutMs).toBe(999);
      expect(cfg.recall.timeoutMs).toBe(123);
      expect(cfg.sessionScope).toBe("project");
      expect(cfg.telemetry).toBe(true);
      expect(cfg.memory).toEqual({ foo: "bar" });
      console.info("pass: options override defaults");
    });
  });
});