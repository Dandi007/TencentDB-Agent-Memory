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
/**
 * Parse and resolve plugin configuration.
 *
 * Applies zod strict parsing, env overrides (env wins over options),
 * kill-switch, apiKey validation, and deny-list compilation.
 *
 * @throws {z.ZodError} if options contain unknown keys or invalid types.
 * @throws {Error} if disabled=false and no apiKey is provided.
 */
export declare function resolvePluginConfig(options: unknown): ResolvedConfig;
//# sourceMappingURL=plugin-config.d.ts.map