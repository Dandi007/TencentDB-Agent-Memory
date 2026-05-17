/**
 * Shared turn-level cache for recall and capture hooks.
 *
 * chat.message populates the cache with the user prompt.
 * recall reads the cached prompt to call handleBeforeRecall.
 * capture reads and clears the cached prompt for handleTurnCommitted.
 */
export interface PendingTurn {
    messageID: string;
    text: string;
}
export declare class TurnCache {
    private pending;
    cacheUserPrompt(sessionID: string, messageID: string, userText: string): void;
    getPending(sessionID: string): PendingTurn | undefined;
    clearPending(sessionID: string): void;
}
//# sourceMappingURL=turn-cache.d.ts.map