export interface CapturedTurn {
    namespace: string;
    sessionID: string;
    userMessageID: string;
    userText: string;
    assistantMessageID: string;
    assistantText: string;
    capturedAt: number;
}
export declare class FakeTurnStore {
    private pending;
    private captured;
    private dedup;
    cacheUserPrompt(namespace: string, messageID: string, text: string): void;
    capture(namespace: string, sessionID: string, lastAssistantMessageID: string, assistantText: string): "captured" | "duplicate" | "no-pending";
    getAll(namespace?: string): readonly CapturedTurn[];
    dedupCount(): number;
    assistantMessageIDs(): string[];
    assertIsolation(nsA: string, nsB: string): void;
}
//# sourceMappingURL=turn-store.d.ts.map