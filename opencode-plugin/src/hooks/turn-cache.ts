/**
 * Shared turn-level cache for recall and capture hooks.
 *
 * chat.message populates the cache with the user prompt.
 * recall reads the cached prompt to call handleBeforeRecall.
 * capture reads and clears the cached prompt for handleTurnCommitted.
 */
export interface PendingTurn {
  messageID: string
  text: string
}

export class TurnCache {
  private pending = new Map<string, PendingTurn>()

  cacheUserPrompt(sessionID: string, messageID: string, userText: string): void {
    this.pending.set(sessionID, { messageID, text: userText })
  }

  getPending(sessionID: string): PendingTurn | undefined {
    return this.pending.get(sessionID)
  }

  clearPending(sessionID: string): void {
    this.pending.delete(sessionID)
  }
}