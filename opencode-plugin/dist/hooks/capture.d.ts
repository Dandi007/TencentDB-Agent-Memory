import type { ResolvedConfig } from "../plugin-config";
import type { CircuitBreaker } from "../circuit-breaker";
import type { TurnCache } from "./turn-cache";
export interface OpenCodeEvent {
    type: string;
    properties?: {
        sessionID?: string;
        status?: {
            type: string;
        };
    };
}
export interface OpenCodeMessagePart {
    type: string;
    text?: string;
}
export interface OpenCodeMessage {
    info: {
        role: string;
        id: string;
        parentID?: string;
        time?: {
            created?: number;
        };
    };
    parts: OpenCodeMessagePart[];
}
export interface OpenCodeClientLike {
    session: {
        messages(params: {
            path: {
                id: string;
            };
        }): Promise<{
            data?: OpenCodeMessage[];
        }>;
    };
}
export interface CaptureCoreLike {
    handleTurnCommitted(turn: {
        userText: string;
        assistantText: string;
        messages: unknown[];
        sessionKey: string;
        sessionId?: string;
        startedAt?: number;
        originalUserMessageCount?: number;
    }): Promise<unknown>;
}
export declare function createCaptureHandler(core: CaptureCoreLike, config: ResolvedConfig, cache: TurnCache, circuitBreaker: CircuitBreaker, workspaceRoot: string): (event: OpenCodeEvent, client: OpenCodeClientLike) => Promise<void>;
//# sourceMappingURL=capture.d.ts.map