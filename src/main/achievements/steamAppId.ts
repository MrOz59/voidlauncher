import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { app } from 'electron'
import { cleanStoreTitle } from '../store/title'

const pendingLookups = new Map<string, Promise<string | null>>()

type CacheFile = {
  version: 1
  byGameUrl: Record<
    string,
    {
      titleNorm?: string
      steamAppId?: string
      resolvedAt?: number
      notFoundAt?: number
    }
  >
}

function cacheDir(): string {
  return path.join(app.getPath('userData'), 'achievement-schemas')
}

function cachePath(): string {
  return path.join(cacheDir(), 'appid-map.json')
}

function safeReadJson(filePath: string): any | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function safeWriteJson(filePath: string, value: any) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${crypto.randomUUID()}.tmp`
    try {
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
      fs.renameSync(tmp, filePath)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  } catch {
    // ignore
  }
}

function normalizeTitle(title: string): string {
  return String(title || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[®™]/g, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function diceCoefficient(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  if (a.length < 2 || b.length < 2) return 0

  const bigrams = (s: string) => {
    const out = new Map<string, number>()
    for (let i = 0; i < s.length - 1; i++) {
      const bg = s.slice(i, i + 2)
      out.set(bg, (out.get(bg) || 0) + 1)
    }
    return out
  }

  const a2 = bigrams(a)
  const b2 = bigrams(b)

  let intersect = 0
  for (const [bg, n] of a2.entries()) {
    const m = b2.get(bg) || 0
    intersect += Math.min(n, m)
  }

  return (2 * intersect) / (Math.max(1, a.length - 1) + Math.max(1, b.length - 1))
}

function scoreTitleMatch(queryTitle: string, candidateTitle: string): number {
  const q = normalizeTitle(queryTitle)
  const c = normalizeTitle(candidateTitle)
  if (!q || !c) return 0
  if (q === c) return 1

  // Penalize obvious non-game entries
  const badWords = ['soundtrack', 'ost', 'dlc', 'demo', 'tool', 'editor', 'pack']
  const hasBad = badWords.some((w) => c.includes(` ${w} `) || c.endsWith(` ${w}`) || c.startsWith(`${w} `))

  let s = diceCoefficient(q, c)
  if (c.includes(q)) s = Math.max(s, 0.92)
  if (q.includes(c)) s = Math.max(s, 0.9)
  if (hasBad) s -= 0.18
  return Math.max(0, Math.min(1, s))
}

function loadCache(): CacheFile {
  const raw = safeReadJson(cachePath())
  if (raw && raw.version === 1 && typeof raw.byGameUrl === 'object' && raw.byGameUrl) {
    return raw as CacheFile
  }
  return { version: 1, byGameUrl: {} }
}

function saveCache(cache: CacheFile) {
  safeWriteJson(cachePath(), cache)
}

function cacheKeyForGameUrl(gameUrl: string): string {
  // Keep URLs as keys, but bound size by hashing if extremely long.
  const u = String(gameUrl || '').trim()
  if (!u) return ''
  if (u.length <= 300) return u
  return `sha1:${crypto.createHash('sha1').update(u).digest('hex')}`
}

type ResolveOptions = {
  gameUrl: string
  title?: string | null
  maxAgeMs?: number
  forceRefresh?: boolean
}

export async function resolveSteamAppIdByTitle(opts: ResolveOptions): Promise<string | null> {
  const original = String(opts.title || '').trim()
  const title = cleanStoreTitle(original)
  const key = cacheKeyForGameUrl(opts.gameUrl)
  if (!title || !key) return null
  const titleNorm = normalizeTitle(title)
  const lookupKey = JSON.stringify([key, titleNorm])
  const pending = pendingLookups.get(lookupKey)
  if (pending) return pending
  const work = resolveTitle(opts, key, title, original, titleNorm)
  pendingLookups.set(lookupKey, work)
  try {
    return await work
  } finally {
    if (pendingLookups.get(lookupKey) === work) pendingLookups.delete(lookupKey)
  }
}

async function resolveTitle(opts: ResolveOptions, key: string, title: string, original: string, titleNorm: string): Promise<string | null> {
  const maxAgeMs = opts.maxAgeMs ?? 30 * 24 * 60 * 60 * 1000
  const entry = loadCache().byGameUrl[key] || {}
  const now = Date.now()
  const stale = entry.titleNorm === titleNorm && /^[1-9]\d{0,9}$/.test(entry.steamAppId || '') ? entry.steamAppId! : null
  if (!opts.forceRefresh) {
    if (stale && entry.resolvedAt && now - entry.resolvedAt < maxAgeMs) return stale
    if (entry.titleNorm === titleNorm && entry.notFoundAt && now - entry.notFoundAt < 10 * 60 * 1000) return stale
  }
  let hadValidResponse = false
  for (const query of [...new Set([title, original])]) {
    try {
      const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}&l=english&cc=us`
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
      if (!res.ok) {
        console.warn(`[SteamAppId] storesearch HTTP ${res.status}`)
        continue
      }
      const json: any = await res.json()
      if (!Array.isArray(json?.items)) {
        console.warn('[SteamAppId] Unexpected storesearch response')
        continue
      }
      hadValidResponse = true
      const scored = json.items
        .filter((it: any) => it && (it.type === 'app' || !it.type) && /^[1-9]\d{0,9}$/.test(String(it.id)) && (it.name || it.title))
        .map((it: any) => {
          const name = String(it.name || it.title || '').trim()
          return { id: String(it.id), name, score: scoreTitleMatch(query, name) }
        })
        .sort((a: { score: number }, b: { score: number }) => b.score - a.score)
      const best = scored[0]
      const second = scored[1]
      // Do not guess between similarly named editions or sequels.
      const ok = best && best.score >= 0.88 &&
        (!second || best.score - second.score >= 0.08 ||
          (normalizeTitle(best.name) === normalizeTitle(query) && normalizeTitle(second.name) !== normalizeTitle(query)))
      if (!ok) continue
      const latest = loadCache()
      latest.byGameUrl[key] = { titleNorm, steamAppId: best.id, resolvedAt: Date.now() }
      saveCache(latest)
      return best.id
    } catch (err) {
      console.warn('[SteamAppId] Lookup failed:', err instanceof Error ? err.name : 'request failed')
    }
  }
  // Only a valid search response can establish a negative cache entry.
  if (hadValidResponse && !stale) {
    const latest = loadCache()
    if (!latest.byGameUrl[key]?.steamAppId || latest.byGameUrl[key]?.titleNorm !== titleNorm) {
      latest.byGameUrl[key] = { titleNorm, notFoundAt: Date.now() }
      saveCache(latest)
    }
  }
  return stale
}
