import type { ResolvedConfig } from "../plugin-config";
import type { CircuitBreaker } from "../circuit-breaker";
import type { TurnCache } from "./turn-cache";
export interface RecallResultLike {
    appendSystemContext?: string;
}
export interface TdaiCoreLike {
    handleBeforeRecall(userText: string, sessionKey: string): Promise<RecallResultLike>;
}
export declare function createRecallHandler(core: TdaiCoreLike, config: ResolvedConfig, cache: TurnCache, circuitBreaker: CircuitBreaker, workspaceRoot: string): (input: {
    sessionID?: string;
}, output: {
    system: string[];
}) => Promise<void>;
//# sourceMappingURL=recall.d.ts.map