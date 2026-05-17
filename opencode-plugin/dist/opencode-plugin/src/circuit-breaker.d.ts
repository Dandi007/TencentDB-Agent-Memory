export declare class CircuitBreaker {
    private state;
    private consecutiveFailures;
    private openReason;
    recordFailure(): void;
    recordSuccess(): void;
    isOpen(): boolean;
    forceOpen(reason: string): void;
    reset(): void;
    getReason(): string | null;
}
//# sourceMappingURL=circuit-breaker.d.ts.map