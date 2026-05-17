import { z } from "zod";

/**
 * Resolved plugin configuration after zod parsing, env overrides,
 * and deny-list compilation.
 */
export interface ResolvedConfig {
  dataDir: string;
  traceFile?: string;
  disabled: boolean;
  llm: {
    apiKey?: string;
    baseUrl?: string;
    model: string;
    timeoutMs: number;
  };
  recall: {
    timeoutMs: number;
  };
  sessionScope: "session" | "project";
  telemetry: boolean;
  memory: Record<string, unknown>;
  redaction: {
    denyList: RegExp[];
  };
}

const llmSchema = z
  .object({
    apiKey: z.string().optional(),
    baseUrl: z.string().optional(),
    model: z.string().default("openai/gpt-5.4-mini-fast"),
    timeoutMs: z.number().default(120000),
  })
  .strict();

const recallSchema = z
  .object({
    timeoutMs: z.number().default(500),
  })
  .strict();

const redactionSchema = z.object({ denyList: z.array(z.string()).optional() }).strict();

const optionsSchema = z
  .object({
    dataDir: z.string().default("~/.opencode/state/memory-tencentdb"),
    traceFile: z.string().optional(),
    disabled: z.boolean().default(false),
    llm: llmSchema.optional(),
    recall: recallSchema.optional(),
    sessionScope: z.enum(["session", "project"]).default("session"),
    telemetry: z.boolean().default(false),
    memory: z.record(z.string(), z.unknown()).default({}),
    redaction: redactionSchema.optional(),
  })
  .strict();

const DEFAULT_DENY_LIST_PATTERNS: string[] = [
  "(?:api[_-]?key|secret|password|token|bearer)\\s*[:=]",
  "sk-[a-zA-Z0-9]{20,}",
  "(?:/etc/passwd|/etc/shadow)",
  "\\.ssh/(?:id_rsa|id_ed25519|known_hosts)",
  "\\.aws/credentials|\\.kube/config|\\.npmrc",
];

function compileDenyList(patterns: string[]): RegExp[] {
  return patterns.map((p, i) => {
    const flags = i === 0 ? "gi" : "g";
    return new RegExp(p, flags);
  });
}

function envString(key: string): string | undefined {
  const v = process.env[key];
  return v !== undefined && v !== "" ? v : undefined;
}

function envFlag(key: string): boolean {
  return process.env[key] === "1";
}

/**
 * Parse and resolve plugin configuration.
 *
 * Applies zod strict parsing, env overrides (env wins over options),
 * kill-switch, apiKey validation, and deny-list compilation.
 *
 * @throws {z.ZodError} if options contain unknown keys or invalid types.
 * @throws {Error} if disabled=false and no apiKey is provided.
 */
export function resolvePluginConfig(options: unknown): ResolvedConfig {
  const raw = optionsSchema.parse(options ?? {});

  const llm = llmSchema.parse(raw.llm ?? {});
  const recall = recallSchema.parse(raw.recall ?? {});
  const redaction = redactionSchema.parse(raw.redaction ?? {});

  let disabled = raw.disabled;
  if (envFlag("OPENCODE_MEMORY_DISABLED")) {
    disabled = true;
  }

  const envApiKey = envString("MEMORY_TENCENTDB_LLM_API_KEY");
  if (envApiKey !== undefined) {
    llm.apiKey = envApiKey;
  }

  const envBaseUrl = envString("MEMORY_TENCENTDB_LLM_BASE_URL");
  if (envBaseUrl !== undefined) {
    llm.baseUrl = envBaseUrl;
  }

  const envModel = envString("MEMORY_TENCENTDB_LLM_MODEL");
  if (envModel !== undefined) {
    llm.model = envModel;
  }

  let dataDir = raw.dataDir;
  const envDataDir = envString("MEMORY_TENCENTDB_DATA_DIR");
  if (envDataDir !== undefined) {
    dataDir = envDataDir;
  }

  if (!disabled) {
    if (!llm.apiKey || llm.apiKey === "") {
      throw new Error(
        "apiKey is required when memory is enabled. " +
          "Set MEMORY_TENCENTDB_LLM_API_KEY env var or provide llm.apiKey in plugin options. " +
          "Or set OPENCODE_MEMORY_DISABLED=1 to disable memory.",
      );
    }
  }

  const patterns =
    redaction.denyList && redaction.denyList.length > 0
      ? redaction.denyList
      : DEFAULT_DENY_LIST_PATTERNS;

  const denyList = compileDenyList(patterns);

  return {
    dataDir,
    traceFile: raw.traceFile,
    disabled,
    llm: {
      apiKey: llm.apiKey,
      baseUrl: llm.baseUrl,
      model: llm.model,
      timeoutMs: llm.timeoutMs,
    },
    recall: {
      timeoutMs: recall.timeoutMs,
    },
    sessionScope: raw.sessionScope,
    telemetry: raw.telemetry,
    memory: raw.memory,
    redaction: {
      denyList,
    },
  };
}
