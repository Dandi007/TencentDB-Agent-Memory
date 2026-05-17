import type { Plugin, PluginInput, PluginModule } from "@opencode-ai/plugin";
import { type RecallResultLike } from "./hooks/recall.js";
interface TdaiCoreInstance {
    initialize(): Promise<void>;
    destroy(): Promise<void>;
    handleBeforeRecall(userText: string, sessionKey: string): Promise<RecallResultLike>;
    handleTurnCommitted(turn: unknown): Promise<unknown>;
}
interface TdaiCoreCtor {
    new (opts: {
        hostAdapter: unknown;
        config: unknown;
        sessionFilter?: unknown;
        instanceId?: string;
    }): TdaiCoreInstance;
}
interface OpenCodeHostAdapterCtor {
    new (opts: {
        dataDir: string;
        workspaceDir: string;
        llmConfig: {
            baseUrl: string;
            apiKey: string;
            model: string;
            timeoutMs?: number;
        };
        logger?: unknown;
        defaultUserId?: string;
    }): {
        readonly hostType: "standalone";
        getRuntimeContext(): unknown;
        getLogger(): unknown;
        getLLMRunnerFactory(): unknown;
    };
}
type ParseConfigFn = (raw: Record<string, unknown> | undefined) => Record<string, unknown>;
export interface ParentModules {
    TdaiCore: TdaiCoreCtor;
    OpenCodeHostAdapter: OpenCodeHostAdapterCtor;
    parseConfig: ParseConfigFn;
}
export declare function serverWithLoader(input: PluginInput, options: Record<string, unknown>, loadModules: () => Promise<ParentModules>): Promise<Record<string, unknown>>;
export declare const server: Plugin;
export declare function createServer(input: PluginInput, options: Record<string, unknown>, modules: ParentModules): Promise<{
    "chat.message"?: undefined;
    "experimental.chat.system.transform"?: undefined;
    event?: undefined;
} | {
    "chat.message": (hookInput: {
        sessionID: string;
        messageID?: string;
    }, output: {
        parts: {
            type: string;
            text?: string;
        }[];
    }) => Promise<void>;
    "experimental.chat.system.transform": (hookInput: {
        sessionID?: string;
    }, output: {
        system: string[];
    }) => Promise<void>;
    event: ({ event }: {
        event: unknown;
    }) => Promise<void>;
}>;
declare const pluginModule: PluginModule;
export default pluginModule;
//# sourceMappingURL=index.d.ts.map