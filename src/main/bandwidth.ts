/**
 * The speed limits the player sets, in KB/s. Zero means no limit.
 *
 * Torrents and direct downloads are limited separately because they run in
 * different processes; torrents are what nearly everything here is.
 */
import { Transform } from 'stream'

/** Below this a transfer looks stalled, and connections start timing out. */
export const MIN_LIMIT_KBPS = 64
export const MAX_LIMIT_KBPS = 1_000_000

export type BandwidthLimits = { downloadKbps: number; uploadKbps: number }

export function normalizeLimitKbps(value: unknown): number {
  const kbps = Math.round(Number(value))
  if (!Number.isFinite(kbps) || kbps <= 0) return 0
  return Math.min(MAX_LIMIT_KBPS, Math.max(MIN_LIMIT_KBPS, kbps))
}

/** Hands out transmission time in order, so parallel transfers share one limit. */
export class RateLimiter {
  private bytesPerSecond = 0
  private freeAt = 0

  constructor(private now: () => number = Date.now) {}

  setLimitKbps(kbps: number): void {
    this.bytesPerSecond = normalizeLimitKbps(kbps) * 1024
    // Time booked at the old speed means nothing at the new one.
    this.freeAt = 0
  }

  /** Books `bytes` and returns how long to wait, in ms, before passing them on. */
  reserve(bytes: number): number {
    if (this.bytesPerSecond <= 0) return 0
    const now = this.now()
    this.freeAt = Math.max(now, this.freeAt) + (bytes / this.bytesPerSecond) * 1000
    return this.freeAt - now
  }

  stream(): Transform {
    return new Transform({
      transform: (chunk, _encoding, callback) => {
        const wait = this.reserve(chunk.length)
        if (wait < 1) callback(null, chunk)
        else setTimeout(() => callback(null, chunk), wait)
      }
    })
  }
}

export const httpDownloadLimiter = new RateLimiter()
