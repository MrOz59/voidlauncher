/**
 * Counts how long each game has been played.
 *
 * The time is saved as it goes rather than at the end: games are detached, so
 * the launcher can be closed, updated or killed while one is running, and an
 * evening of play should not depend on it still being there.
 *
 * No Electron and no database here: the clock and the storage come from outside.
 */

export const PLAY_TICK_MS = 60_000
/** A gap this long between ticks is a suspended machine, not someone playing. */
const SUSPEND_GAP_MS = 2 * PLAY_TICK_MS

type PlaySession = { lastTickAt: number; pendingMs: number }

export type PlaySessionOptions = {
  addMinutes: (gameUrl: string, minutes: number) => void
  isRunning: (gameUrl: string) => boolean
  now?: () => number
}

export class PlaySessions {
  private sessions = new Map<string, PlaySession>()
  private now: () => number

  constructor(private options: PlaySessionOptions) {
    this.now = options.now ?? Date.now
  }

  start(gameUrl: string): void {
    this.sessions.set(gameUrl, { lastTickAt: this.now(), pendingMs: 0 })
    // Zero minutes, but it is also what records when the game was last opened.
    this.save(gameUrl, 0)
  }

  /** Safe to call more than once: an exit can be noticed from several places. */
  end(gameUrl: string): void {
    this.advance(gameUrl)
    this.sessions.delete(gameUrl)
  }

  tick(): void {
    for (const gameUrl of [...this.sessions.keys()]) {
      // Dropped without an exit being seen. How much of the gap was play is
      // anyone's guess, so none of it counts.
      if (!this.options.isRunning(gameUrl)) this.sessions.delete(gameUrl)
      else this.advance(gameUrl)
    }
  }

  /** The launcher is closing; the games may not be. */
  flush(): void {
    for (const gameUrl of this.sessions.keys()) this.advance(gameUrl)
  }

  private advance(gameUrl: string): void {
    const session = this.sessions.get(gameUrl)
    if (!session) return

    const now = this.now()
    const elapsed = Math.max(0, now - session.lastTickAt)
    session.lastTickAt = now
    session.pendingMs += elapsed > SUSPEND_GAP_MS ? PLAY_TICK_MS : elapsed

    const minutes = Math.floor(session.pendingMs / 60_000)
    if (minutes <= 0) return
    session.pendingMs -= minutes * 60_000
    this.save(gameUrl, minutes)
  }

  private save(gameUrl: string, minutes: number): void {
    try {
      this.options.addMinutes(gameUrl, minutes)
    } catch (err: any) {
      console.warn('[PlayTime] Failed to save:', err?.message || err)
    }
  }
}
