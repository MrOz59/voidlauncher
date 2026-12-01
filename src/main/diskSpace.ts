import fs from 'fs'
import path from 'path'

/** The closest directory that exists: a download folder is often created on demand. */
function existingAncestor(target: string): string | null {
  let current = path.resolve(String(target || '.'))
  for (let depth = 0; depth < 32; depth++) {
    if (fs.existsSync(current)) return current
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
  return null
}

/**
 * Free space on the filesystem holding `target`.
 *
 * Returns null when the platform or the Node build cannot answer — callers
 * treat that as "cannot tell", never as "no space".
 */
export function freeSpaceBytes(target: string): number | null {
  try {
    const existing = existingAncestor(target)
    const stats = existing && typeof fs.statfsSync === 'function' ? fs.statfsSync(existing) : null
    return stats ? Number(stats.bavail) * Number(stats.bsize) : null
  } catch {
    return null
  }
}

/** Tells whether two paths draw from the same free space. */
function volumeOf(target: string): string | null {
  try {
    const existing = existingAncestor(target)
    return existing ? String(fs.statSync(existing).dev) : null
  } catch {
    return null
  }
}

export function toGigabytes(bytes: number): number {
  return bytes / (1024 * 1024 * 1024)
}

/** What a download still has to write, and where. */
export type SpaceNeed = {
  download: { path: string; bytes: number }
  /** Unpacked files; at least as large as the archives they come out of. */
  extract: { path: string; bytes: number }
}

export type SpaceShortage = {
  stage: 'download' | 'extract'
  path: string
  requiredBytes: number
  freeBytes: number
}

/**
 * Knows what every download in progress is still going to use, so that three
 * games that each fit on their own are not all told they fit together.
 */
export class SpaceLedger {
  private needs = new Map<string, SpaceNeed>()

  constructor(
    private freeSpace: (target: string) => number | null = freeSpaceBytes,
    private volume: (target: string) => string | null = volumeOf
  ) {}

  update(id: string, need: SpaceNeed): void {
    this.needs.set(id, need)
  }

  release(id: string): void {
    this.needs.delete(id)
  }

  /** The first stage that will not fit, or null when both do or nobody can tell. */
  shortage(id: string): SpaceShortage | null {
    const need = this.needs.get(id)
    if (!need) return null

    const downloadVolume = this.volume(need.download.path)
    const downloadFree = this.available(id, need.download.path, downloadVolume)
    if (downloadFree !== null && need.download.bytes > downloadFree) {
      return { stage: 'download', path: need.download.path, requiredBytes: need.download.bytes, freeBytes: downloadFree }
    }

    const extractVolume = this.volume(need.extract.path)
    const extractFree = this.available(id, need.extract.path, extractVolume)
    // The archives are still there while they are being unpacked.
    const required = need.extract.bytes + (downloadVolume === extractVolume ? need.download.bytes : 0)
    if (need.extract.bytes > 0 && extractFree !== null && required > extractFree) {
      return { stage: 'extract', path: need.extract.path, requiredBytes: required, freeBytes: extractFree }
    }
    return null
  }

  private available(id: string, target: string, volume: string | null): number | null {
    const free = this.freeSpace(target)
    if (free === null || volume === null) return free

    let promised = 0
    for (const [other, need] of this.needs) {
      if (other === id) continue
      for (const part of [need.download, need.extract]) {
        if (this.volume(part.path) === volume) promised += part.bytes
      }
    }
    return Math.max(0, free - promised)
  }
}
