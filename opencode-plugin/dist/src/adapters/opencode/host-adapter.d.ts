import type { StandaloneLLMConfig } from "../standalone/llm-runner.js";
import type { HostAdapter, RuntimeContext, Logger, LLMRunnerFactory } from "../../core/types.js";
export interface OpenCodeHostAdapterOptions {
    dataDir: string;
    workspaceDir: string;
    llmConfig: StandaloneLLMConfig;
    logger?: Logger;
    defaultUserId?: string;
}
export declare class OpenCodeHostAdapter implements HostAdapter {
    readonly hostType: "standalone";
    private dataDir;
    private workspaceDir;
    private logger;
    private runnerFactory;
    private defaultUserId;
    constructor(opts: OpenCodeHostAdapterOptions);
    getRuntimeContext(): RuntimeContext;
    buildRuntimeContextForRequest(params: {
        sessionId: string;
        sessionKey: string;
        userId?: string;
    }): RuntimeContext;
    getLogger(): Logger;
    getLLMRunnerFactory(): LLMRunnerFactory;
}
//# sourceMappingURL=host-adapter.d.ts.map