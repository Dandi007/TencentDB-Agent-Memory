import { StandaloneLLMRunnerFactory } from "../standalone/llm-runner.js";
import type { StandaloneLLMConfig } from "../standalone/llm-runner.js";
import type {
  HostAdapter,
  RuntimeContext,
  Logger,
  LLMRunnerFactory,
} from "../../core/types.js";

export interface OpenCodeHostAdapterOptions {
  dataDir: string;
  workspaceDir: string;
  llmConfig: StandaloneLLMConfig;
  logger?: Logger;
  defaultUserId?: string;
}

export class OpenCodeHostAdapter implements HostAdapter {
  readonly hostType = "standalone" as const;

  private dataDir: string;
  private workspaceDir: string;
  private logger: Logger;
  private runnerFactory: StandaloneLLMRunnerFactory;
  private defaultUserId: string;

  constructor(opts: OpenCodeHostAdapterOptions) {
    if (!opts.llmConfig.apiKey) {
      throw new Error("apiKey required");
    }
    this.dataDir = opts.dataDir;
    this.workspaceDir = opts.workspaceDir;
    this.logger = opts.logger ?? console;
    this.defaultUserId = opts.defaultUserId ?? "default_user";

    this.runnerFactory = new StandaloneLLMRunnerFactory({
      config: opts.llmConfig,
      logger: this.logger,
    });
  }

  getRuntimeContext(): RuntimeContext {
    return {
      userId: this.defaultUserId,
      sessionId: "",
      sessionKey: "",
      platform: "opencode",
      workspaceDir: this.workspaceDir,
      dataDir: this.dataDir,
    };
  }

  buildRuntimeContextForRequest(params: {
    sessionId: string;
    sessionKey: string;
    userId?: string;
  }): RuntimeContext {
    return {
      userId: params.userId ?? this.defaultUserId,
      sessionId: params.sessionId,
      sessionKey: params.sessionKey,
      platform: "opencode",
      workspaceDir: this.workspaceDir,
      dataDir: this.dataDir,
    };
  }

  getLogger(): Logger {
    return this.logger;
  }

  getLLMRunnerFactory(): LLMRunnerFactory {
    return this.runnerFactory;
  }
}