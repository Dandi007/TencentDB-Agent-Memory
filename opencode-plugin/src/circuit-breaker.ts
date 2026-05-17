type State = "closed" | "open";

export class CircuitBreaker {
  private state: State = "closed";
  private consecutiveFailures = 0;
  private openReason: string | null = null;

  recordFailure(): void {
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= 5) {
      this.state = "open";
      this.openReason = `opened after ${this.consecutiveFailures} consecutive failures`;
    }
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.state = "closed";
    this.openReason = null;
  }

  isOpen(): boolean {
    return this.state === "open";
  }

  forceOpen(reason: string): void {
    this.state = "open";
    this.openReason = reason;
  }

  reset(): void {
    this.state = "closed";
    this.consecutiveFailures = 0;
    this.openReason = null;
  }

  getReason(): string | null {
    return this.openReason;
  }
}