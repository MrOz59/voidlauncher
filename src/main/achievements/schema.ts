import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { load } from 'cheerio'
import crypto from 'crypto'
import { getSetting } from '../db'
import { getUiLanguage } from '../i18nMain'

export type AchievementSchemaItem = {
  id: string
  name: string
  description?: string
  iconUrl?: string
  percent?: number
  hidden?: boolean
}

type CachedSchema = {
  steamAppId: string
  fetchedAt: number
  parserVersion?: number
  language?: string
  source?: 'web-api' | 'player-service'
  items: AchievementSchemaItem[]
}

type CachedCustomSchema = {
  gameUrl: string
  fetchedAt: number
  items: AchievementSchemaItem[]
}

// ========================================
// Utility helpers
// ========================================

const SCHEMA_CACHE_VERSION = 3
const schemaInFlight = new Map<string, Promise<AchievementSchemaItem[]>>()
const recentFailures = new Map<string, { at: number; items: AchievementSchemaItem[] }>()
const degradedSchemas = new WeakSet<AchievementSchemaItem[]>()

export function isDegradedAchievementSchema(items: AchievementSchemaItem[]): boolean {
  return degradedSchemas.has(items)
}

function achievementLanguage(): string {
  const locale = getUiLanguage().toLowerCase().replace(/_/g, '-')
  const map: Record<string, string> = { pt: 'brazilian', es: 'spanish', ru: 'russian', de: 'german', fr: 'french', it: 'italian', ja: 'japanese', ko: 'koreana', pl: 'polish', tr: 'turkish', uk: 'ukrainian', nl: 'dutch', sv: 'swedish', da: 'danish', fi: 'finnish', no: 'norwegian', cs: 'czech', hu: 'hungarian', ro: 'romanian', th: 'thai', vi: 'vietnamese', id: 'indonesian', el: 'greek', bg: 'bulgarian' }
  if (locale === 'pt-pt') return 'portuguese'
  if (['zh-tw', 'zh-hk', 'zh-hant'].includes(locale)) return 'tchinese'
  if (locale.startsWith('zh')) return 'schinese'
  if (locale === 'es-419') return 'latam'
  return map[locale.split('-')[0]] || 'english'
}

function schemasDir(): string {
  return path.join(app.getPath('userData'), 'achievement-schemas')
}

function communitySchemasDir(): string {
  return path.join(schemasDir(), 'community')
}

function communitySchemaPath(steamAppId: string): string {
  return path.join(communitySchemasDir(), `${steamAppId}.json`)
}

function schemaPath(steamAppId: string): string {
  return path.join(schemasDir(), `${steamAppId}.json`)
}

function customSchemaPathForGameUrl(gameUrl: string): string {
  const hash = crypto.createHash('sha1').update(String(gameUrl || '')).digest('hex')
  return path.join(schemasDir(), `custom-${hash}.json`)
}

function safeReadJson(filePath: string): any | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function readCommunitySchema(steamAppId: string): AchievementSchemaItem[] {
  const clean = String(steamAppId || '').trim()
  if (!clean) return []
  const raw = safeReadJson(communitySchemaPath(clean))
  if (!raw) return []
  return normalizeSchemaItems(raw)
}

async function fetchCommunitySchemaRemote(steamAppId: string): Promise<AchievementSchemaItem[]> {
  const base = String(getSetting('achievement_schema_base_url') || process.env.ACHIEVEMENTS_SCHEMA_BASE_URL || '').trim()
  const clean = String(steamAppId || '').trim()
  if (!base || !clean) return []

  const url = `${base.replace(/\/+$/,'')}/${encodeURIComponent(clean)}.json`
  try {
    const res = await fetchWithTimeout(url, 12000)
    if (!res.ok) return []
    const json: any = await res.json()
    return normalizeSchemaItems(json)
  } catch {
    return []
  }
}

function normalizeId(id: string): string {
  return String(id || '')
    .trim()
    .replace(/^ACH[._-]/i, '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .toUpperCase()
}

export function matchAchievementId(unlockedIdRaw: string, schemaIdRaw: string): boolean {
  const a = normalizeId(unlockedIdRaw)
  const b = normalizeId(schemaIdRaw)
  if (!a || !b) return false
  if (a === b) return true
  if (a.startsWith('ACH_') && a.slice(4) === b) return true
  if (b.startsWith('ACH_') && b.slice(4) === a) return true
  return false
}

// ========================================
// Steam Web API Key
// ========================================

function steamWebApiKey(): string {
  const fromSetting = getSetting('steam_web_api_key')
  const fromEnv = process.env.STEAM_WEB_API_KEY
  return String(fromSetting || fromEnv || '').trim()
}

// ========================================
// Steam Web API fetch (preferred)
// ========================================

function formatSteamCdnIconUrl(appId: string, iconHash: string): string {
  const v = String(iconHash || '').trim()
  if (!v) return ''
  if (v.startsWith('http://') || v.startsWith('https://')) return v
  if (!/^[a-f0-9]{40}(?:\.(?:jpg|jpeg|png|webp))?$/i.test(v)) return ''
  return `https://shared.fastly.steamstatic.com/community_assets/images/apps/${encodeURIComponent(appId)}/${v.includes('.') ? v : `${v}.jpg`}`
}

async function fetchWithTimeout(url: string, timeoutMs: number = 12000): Promise<Response> {
  const request = () => fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' }
  })
  const response = await request()
  const retryAfter = response.headers.get('retry-after')
  const seconds = retryAfter === null ? NaN : Number(retryAfter)
  const retryable = [502, 503, 504].includes(response.status) ||
    (response.status === 429 && Number.isFinite(seconds) && seconds >= 0 && seconds <= 2)
  if (!retryable || (retryAfter !== null && (!Number.isFinite(seconds) || seconds > 2))) return response
  await response.body?.cancel().catch(() => {})
  await new Promise(resolve => setTimeout(resolve, Math.max(500, (seconds || 0) * 1000)))
  return request()
}

async function fetchSteamWebApiSchemaForLanguage(
  steamAppId: string,
  apiKey: string,
  language: string
): Promise<Map<string, any>> {
  const url = `https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/?key=${encodeURIComponent(apiKey)}&appid=${encodeURIComponent(steamAppId)}&l=${encodeURIComponent(language)}`

  try {
    const res = await fetchWithTimeout(url, 12000)
    if (!res.ok) {
      console.warn(`[Schema] Steam Web API returned ${res.status} for ${language}`)
      return new Map()
    }
    const json: any = await res.json()
    const achievements = json?.game?.availableGameStats?.achievements
    if (!Array.isArray(achievements)) return new Map()

    const out = new Map<string, any>()
    for (const a of achievements) {
      const name = String(a?.name || '').trim()
      if (!name) continue
      out.set(name, a)
    }
    return out
  } catch (err) {
    console.warn(`[Schema] Steam Web API fetch error (${language}):`, err instanceof Error ? err.name : 'request failed')
    return new Map()
  }
}

type GlobalAchievementPercent = {
  name: string
  percent: number
}

async function fetchGlobalAchievementPercentagesList(steamAppId: string): Promise<GlobalAchievementPercent[]> {
  const url = `https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/?gameid=${encodeURIComponent(steamAppId)}`

  try {
    const res = await fetchWithTimeout(url, 10000)
    if (!res.ok) {
      console.warn(`[Schema] Global stats HTTP ${res.status} for appid=${steamAppId}`)
      return []
    }
    const json: any = await res.json()
    const arr = json?.achievementpercentages?.achievements
    if (!Array.isArray(arr)) return []

    const out: GlobalAchievementPercent[] = []
    for (const it of arr) {
      const name = String(it?.name || '').trim()
      const percent = it?.percent == null || it.percent === '' ? NaN : Number(it.percent)
      if (name && Number.isFinite(percent) && percent >= 0 && percent <= 100) {
        out.push({ name, percent })
      }
    }
    return out
  } catch {
    return []
  }
}

async function fetchGlobalAchievementPercentages(steamAppId: string): Promise<Map<string, number>> {
  const items = await fetchGlobalAchievementPercentagesList(steamAppId)
  return new Map(items.map((it) => [it.name, it.percent]))
}

async function fetchSteamWebApiSchema(steamAppId: string, apiKey: string, language: string): Promise<AchievementSchemaItem[]> {
  console.log(`[Schema] Fetching Steam Web API schema for appid=${steamAppId}`)

  const [localized, en, percentages] = await Promise.all([
    fetchSteamWebApiSchemaForLanguage(steamAppId, apiKey, language),
    language === 'english' ? Promise.resolve(new Map<string, any>()) : fetchSteamWebApiSchemaForLanguage(steamAppId, apiKey, 'english'),
    fetchGlobalAchievementPercentages(steamAppId)
  ])

  console.log(`[Schema] Steam Web API results: ${language}=${localized.size}, EN=${en.size}, percentages=${percentages.size}`)

  // Prefer the configured language, then English.
  const merged = new Map<string, AchievementSchemaItem>()

  const processEntry = (apiName: string, entry: any, isPrimary: boolean) => {
    const id = String(apiName || '').trim()
    if (!id) return

    const displayName = String(entry?.displayName || '').trim()
    const description = String(entry?.description || '').trim()
    const icon = entry?.icon ? formatSteamCdnIconUrl(steamAppId, String(entry.icon)) : ''
    const percent = percentages.get(id)
    const hidden = entry?.hidden != null ? Boolean(entry.hidden) : undefined

    const existing = merged.get(id)
    if (!existing) {
      merged.set(id, {
        id,
        name: displayName || id,
        description: description || undefined,
        iconUrl: icon || undefined,
        percent: Number.isFinite(percent) ? percent : undefined,
        hidden
      })
    } else if (!isPrimary) {
      // Fill missing from secondary language
      merged.set(id, {
        ...existing,
        name: existing.name === id ? displayName || id : existing.name,
        description: existing.description || description || undefined,
        iconUrl: existing.iconUrl || icon || undefined,
        percent: existing.percent ?? (Number.isFinite(percent) ? percent : undefined),
        hidden: existing.hidden ?? hidden
      })
    }
  }

  // Process localized entries first, then English.
  for (const [name, entry] of localized) processEntry(name, entry, true)
  for (const [name, entry] of en) processEntry(name, entry, false)

  return Array.from(merged.values())
}

// ========================================
// Steam Community scraping (fallback)
// ========================================

/** Public structured response: retain official IDs, not display order. */
export function parsePlayerServiceSchema(appId: string, payload: any): AchievementSchemaItem[] {
  const raw = payload?.response?.achievements
  if (!Array.isArray(raw)) return []
  const items = new Map<string, AchievementSchemaItem>()
  for (const entry of raw) {
    const id = typeof entry?.internal_name === 'string' ? entry.internal_name.trim() : ''
    if (!id || items.has(id.toUpperCase())) continue
    const rate = String(entry?.player_percent_unlocked ?? '').trim().replace(',', '.')
    const percent = rate ? Number(rate) : NaN
    const hidden = entry?.hidden
    items.set(id.toUpperCase(), {
      id,
      name: String(entry?.localized_name || '').trim() || id,
      description: String(entry?.localized_desc || '').trim() || undefined,
      iconUrl: formatSteamCdnIconUrl(appId, String(entry?.icon || '')) || undefined,
      percent: Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent : undefined,
      hidden: typeof hidden === 'boolean' ? hidden : hidden === 0 || hidden === 1 ? Boolean(hidden) : undefined
    })
  }
  return [...items.values()]
}

async function fetchPlayerServiceSchema(appId: string, language: string): Promise<AchievementSchemaItem[]> {
  try {
    const url = `https://api.steampowered.com/IPlayerService/GetGameAchievements/v1/?appid=${encodeURIComponent(appId)}&language=${encodeURIComponent(language)}`
    const response = await fetchWithTimeout(url)
    if (!response.ok) {
      console.warn(`[Schema] Player Service HTTP ${response.status} for appid=${appId}`)
      return []
    }
    return parsePlayerServiceSchema(appId, await response.json())
  } catch (err) {
    console.warn('[Schema] Player Service request failed:', err instanceof Error ? err.name : 'request failed')
    return []
  }
}

/** Global statistics provide real IDs even when the HTML layout changes. */
export function mergeLegacyCommunitySchema(html: string, global: GlobalAchievementPercent[]): AchievementSchemaItem[] {
  const items = new Map(global.map(entry => [entry.name, { id: entry.name, name: entry.name, percent: entry.percent } as AchievementSchemaItem]))
  const $ = load(html)
  $('.achieveRow').each((_idx, row) => {
    const element = $(row)
    const title = element.find('.achieveTxt h3').first().text().trim() || element.find('h3').first().text().trim()
    const desc = element.find('.achieveTxt h5').first().text().trim() || element.find('h5').first().text().trim()
    const icon = element.find('.achieveImgHolder img').attr('src') || element.find('img').attr('src')
    const explicitId = element.attr('data-achievement-id') || element.attr('data-achievement-name')
    const matches = [...items.keys()].filter(id => explicitId ? id.toUpperCase() === explicitId.toUpperCase() : !!title && normalizeId(id) === normalizeId(title))
    if (matches.length !== 1) return
    const id = matches[0]
    items.set(id, { ...items.get(id)!, name: title || id, description: desc || undefined, iconUrl: icon || undefined })
  })
  return [...items.values()]
}

async function fetchSteamCommunitySchema(appId: string, language: string): Promise<AchievementSchemaItem[]> {
  const global = await fetchGlobalAchievementPercentagesList(appId)
  if (!global.length) return []
  try {
    const res = await fetchWithTimeout(`https://steamcommunity.com/achievements/${encodeURIComponent(appId)}?l=${encodeURIComponent(language)}`, 10000)
    if (res.ok) return mergeLegacyCommunitySchema(await res.text(), global)
    console.warn(`[Schema] Community HTTP ${res.status} for appid=${appId}`)
  } catch (err) {
    console.warn('[Schema] Community lookup failed:', err instanceof Error ? err.name : 'request failed')
  }
  return mergeLegacyCommunitySchema('', global)
}

export async function getAchievementSchema(
  steamAppId: string,
  opts?: { maxAgeMs?: number; forceRefresh?: boolean }
): Promise<AchievementSchemaItem[]> {
  const clean = String(steamAppId || '').trim()
  if (!/^[1-9]\d{0,9}$/.test(clean)) return []
  const communityLocal = readCommunitySchema(clean)
  if (communityLocal.length) return communityLocal
  const language = achievementLanguage()
  const key = `${clean}:${language}`
  const pending = schemaInFlight.get(key)
  if (pending) return pending
  const work = loadAchievementSchema(clean, language, opts)
  schemaInFlight.set(key, work)
  try {
    return await work
  } finally {
    if (schemaInFlight.get(key) === work) schemaInFlight.delete(key)
  }
}

async function loadAchievementSchema(clean: string, language: string, opts?: { maxAgeMs?: number; forceRefresh?: boolean }): Promise<AchievementSchemaItem[]> {
  const maxAgeMs = opts?.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000
  const key = `${clean}:${language}`
  const p = path.join(schemasDir(), `${clean}-${language}.json`)
  const raw = (safeReadJson(p) || safeReadJson(schemaPath(clean))) as CachedSchema | null
  // v2 HTML schemas could contain incorrectly paired IDs.
  const cached = raw?.steamAppId === clean && raw.parserVersion === SCHEMA_CACHE_VERSION &&
    Array.isArray(raw.items) && raw.items.length > 0 ? raw : null
  const apiKey = steamWebApiKey()
  if (!opts?.forceRefresh) {
    if (cached && cached.language === language && Date.now() - cached.fetchedAt <= maxAgeMs) return cached.items
    const failure = recentFailures.get(key)
    if (failure && Date.now() - failure.at < 60_000) return failure.items
  }
  recentFailures.delete(key)

  const communityRemote = await fetchCommunitySchemaRemote(clean)
  if (communityRemote.length) return communityRemote

  let items: AchievementSchemaItem[] = []
  let source: CachedSchema['source'] = 'player-service'
  if (apiKey) {
    items = await fetchSteamWebApiSchema(clean, apiKey, language)
    if (items.length) source = 'web-api'
  }
  if (!items.length) {
    items = await fetchPlayerServiceSchema(clean, language)
    if (!items.length && language !== 'english') items = await fetchPlayerServiceSchema(clean, 'english')
  }
  if (items.length) {
    const global = await fetchGlobalAchievementPercentagesList(clean)
    const found = new Set(items.map(item => item.id.toUpperCase()))
    const missing = global.filter(entry => !found.has(entry.name.toUpperCase()))
    if (!missing.length) {
      try {
        fs.mkdirSync(schemasDir(), { recursive: true })
        const payload: CachedSchema = { steamAppId: clean, fetchedAt: Date.now(), parserVersion: SCHEMA_CACHE_VERSION, language, source, items }
        const tmp = `${p}.${crypto.randomUUID()}.tmp`
        try {
          fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
          fs.renameSync(tmp, p)
        } finally {
          fs.rmSync(tmp, { force: true })
        }
      } catch (err) {
        console.warn('[Schema] Failed to save cache:', err)
      }
      return items
    }
    const old = new Map((cached?.items || []).map(item => [item.id.toUpperCase(), item]))
    items.push(...missing.map(entry => ({
      ...(old.get(entry.name.toUpperCase()) || { id: entry.name, name: entry.name }),
      percent: entry.percent
    })))
  } else if (cached) {
    items = cached.items
    console.warn(`[Schema] Using stale schema for appid=${clean}`)
  } else {
    items = await fetchSteamCommunitySchema(clean, language)
  }
  degradedSchemas.add(items)
  console.warn(`[Schema] Degraded schema for appid=${clean}: ${items.length} items`)
  recentFailures.set(key, { at: Date.now(), items })
  if (recentFailures.size > 256) recentFailures.delete(recentFailures.keys().next().value!)
  return items
}

// ========================================
// Custom schema (user-imported)
// ========================================

function normalizeSchemaItems(raw: any): AchievementSchemaItem[] {
  const items = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : []
  if (!Array.isArray(items)) return []

  const out: AchievementSchemaItem[] = []
  for (const it of items) {
    const id = String(it?.id || it?.apiName || it?.apiname || '').trim()
    const name = String(it?.name || it?.displayName || it?.title || '').trim()
    if (!id || !name) continue
    out.push({
      id,
      name,
      description: it?.description ? String(it.description).trim() : undefined,
      iconUrl: it?.iconUrl || it?.icon ? String(it.iconUrl || it.icon).trim() : undefined,
      percent: typeof it?.percent === 'number' ? it.percent : undefined,
      hidden: typeof it?.hidden === 'boolean' ? it.hidden : undefined
    })
  }

  const seen = new Set<string>()
  return out.filter((it) => {
    const key = normalizeId(it.id)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function getCustomAchievementSchemaForGame(gameUrl: string): AchievementSchemaItem[] | null {
  const url = String(gameUrl || '').trim()
  if (!url) return null

  const p = customSchemaPathForGameUrl(url)
  const cached = safeReadJson(p) as CachedCustomSchema | null
  if (!cached || cached.gameUrl !== url || !Array.isArray(cached.items)) return null
  return normalizeSchemaItems(cached.items)
}

export function setCustomAchievementSchemaForGame(
  gameUrl: string,
  raw: any
): { success: boolean; error?: string; count?: number } {
  const url = String(gameUrl || '').trim()
  if (!url) return { success: false, error: 'gameUrl ausente' }

  const items = normalizeSchemaItems(raw)
  if (!items.length) return { success: false, error: 'Schema inválido (nenhuma conquista válida encontrada)' }

  try {
    fs.mkdirSync(schemasDir(), { recursive: true })
    const p = customSchemaPathForGameUrl(url)
    const payload: CachedCustomSchema = { gameUrl: url, fetchedAt: Date.now(), items }
    fs.writeFileSync(p, JSON.stringify(payload, null, 2), 'utf8')
    return { success: true, count: items.length }
  } catch (e: any) {
    return { success: false, error: e?.message || 'Falha ao salvar schema' }
  }
}

export function clearCustomAchievementSchemaForGame(gameUrl: string): { success: boolean; error?: string } {
  const url = String(gameUrl || '').trim()
  if (!url) return { success: false, error: 'gameUrl ausente' }
  try {
    const p = customSchemaPathForGameUrl(url)
    if (fs.existsSync(p)) fs.rmSync(p, { force: true })
    return { success: true }
  } catch (e: any) {
    return { success: false, error: e?.message || 'Falha ao remover schema' }
  }
}

// Clear cached schema for a specific appid (force refresh on next request)
export function clearCachedSchema(steamAppId: string): boolean {
  const clean = String(steamAppId || '').trim()
  if (!clean) return false
  try {
    if (!/^[1-9]\d{0,9}$/.test(clean)) return false
    let removed = false
    const dir = schemasDir()
    if (fs.existsSync(dir)) {
      for (const file of fs.readdirSync(dir)) {
        if (file === `${clean}.json` || new RegExp(`^${clean}-[a-z]+\\.jsonimport fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { load } from 'cheerio'
import crypto from 'crypto'
import { getSetting } from '../db'
import { getUiLanguage } from '../i18nMain'

export type AchievementSchemaItem = {
  id: string
  name: string
  description?: string
  iconUrl?: string
  percent?: number
  hidden?: boolean
}

type CachedSchema = {
  steamAppId: string
  fetchedAt: number
  parserVersion?: number
  language?: string
  source?: 'web-api' | 'player-service'
  items: AchievementSchemaItem[]
}

type CachedCustomSchema = {
  gameUrl: string
  fetchedAt: number
  items: AchievementSchemaItem[]
}

// ========================================
// Utility helpers
// ========================================

const SCHEMA_CACHE_VERSION = 3
const schemaInFlight = new Map<string, Promise<AchievementSchemaItem[]>>()
const recentFailures = new Map<string, { at: number; items: AchievementSchemaItem[] }>()
const degradedSchemas = new WeakSet<AchievementSchemaItem[]>()

export function isDegradedAchievementSchema(items: AchievementSchemaItem[]): boolean {
  return degradedSchemas.has(items)
}

function achievementLanguage(): string {
  const locale = getUiLanguage().toLowerCase().replace(/_/g, '-')
  const map: Record<string, string> = { pt: 'brazilian', es: 'spanish', ru: 'russian', de: 'german', fr: 'french', it: 'italian', ja: 'japanese', ko: 'koreana', pl: 'polish', tr: 'turkish', uk: 'ukrainian', nl: 'dutch', sv: 'swedish', da: 'danish', fi: 'finnish', no: 'norwegian', cs: 'czech', hu: 'hungarian', ro: 'romanian', th: 'thai', vi: 'vietnamese', id: 'indonesian', el: 'greek', bg: 'bulgarian' }
  if (locale === 'pt-pt') return 'portuguese'
  if (['zh-tw', 'zh-hk', 'zh-hant'].includes(locale)) return 'tchinese'
  if (locale.startsWith('zh')) return 'schinese'
  if (locale === 'es-419') return 'latam'
  return map[locale.split('-')[0]] || 'english'
}

function schemasDir(): string {
  return path.join(app.getPath('userData'), 'achievement-schemas')
}

function communitySchemasDir(): string {
  return path.join(schemasDir(), 'community')
}

function communitySchemaPath(steamAppId: string): string {
  return path.join(communitySchemasDir(), `${steamAppId}.json`)
}

function schemaPath(steamAppId: string): string {
  return path.join(schemasDir(), `${steamAppId}.json`)
}

function customSchemaPathForGameUrl(gameUrl: string): string {
  const hash = crypto.createHash('sha1').update(String(gameUrl || '')).digest('hex')
  return path.join(schemasDir(), `custom-${hash}.json`)
}

function safeReadJson(filePath: string): any | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function readCommunitySchema(steamAppId: string): AchievementSchemaItem[] {
  const clean = String(steamAppId || '').trim()
  if (!clean) return []
  const raw = safeReadJson(communitySchemaPath(clean))
  if (!raw) return []
  return normalizeSchemaItems(raw)
}

async function fetchCommunitySchemaRemote(steamAppId: string): Promise<AchievementSchemaItem[]> {
  const base = String(getSetting('achievement_schema_base_url') || process.env.ACHIEVEMENTS_SCHEMA_BASE_URL || '').trim()
  const clean = String(steamAppId || '').trim()
  if (!base || !clean) return []

  const url = `${base.replace(/\/+$/,'')}/${encodeURIComponent(clean)}.json`
  try {
    const res = await fetchWithTimeout(url, 12000)
    if (!res.ok) return []
    const json: any = await res.json()
    return normalizeSchemaItems(json)
  } catch {
    return []
  }
}

function normalizeId(id: string): string {
  return String(id || '')
    .trim()
    .replace(/^ACH[._-]/i, '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .toUpperCase()
}

export function matchAchievementId(unlockedIdRaw: string, schemaIdRaw: string): boolean {
  const a = normalizeId(unlockedIdRaw)
  const b = normalizeId(schemaIdRaw)
  if (!a || !b) return false
  if (a === b) return true
  if (a.startsWith('ACH_') && a.slice(4) === b) return true
  if (b.startsWith('ACH_') && b.slice(4) === a) return true
  return false
}

// ========================================
// Steam Web API Key
// ========================================

function steamWebApiKey(): string {
  const fromSetting = getSetting('steam_web_api_key')
  const fromEnv = process.env.STEAM_WEB_API_KEY
  return String(fromSetting || fromEnv || '').trim()
}

// ========================================
// Steam Web API fetch (preferred)
// ========================================

function formatSteamCdnIconUrl(appId: string, iconHash: string): string {
  const v = String(iconHash || '').trim()
  if (!v) return ''
  if (v.startsWith('http://') || v.startsWith('https://')) return v
  if (!/^[a-f0-9]{40}(?:\.(?:jpg|jpeg|png|webp))?$/i.test(v)) return ''
  return `https://shared.fastly.steamstatic.com/community_assets/images/apps/${encodeURIComponent(appId)}/${v.includes('.') ? v : `${v}.jpg`}`
}

async function fetchWithTimeout(url: string, timeoutMs: number = 12000): Promise<Response> {
  const request = () => fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' }
  })
  const response = await request()
  const retryAfter = response.headers.get('retry-after')
  const seconds = retryAfter === null ? NaN : Number(retryAfter)
  const retryable = [502, 503, 504].includes(response.status) ||
    (response.status === 429 && Number.isFinite(seconds) && seconds >= 0 && seconds <= 2)
  if (!retryable || (retryAfter !== null && (!Number.isFinite(seconds) || seconds > 2))) return response
  await response.body?.cancel().catch(() => {})
  await new Promise(resolve => setTimeout(resolve, Math.max(500, (seconds || 0) * 1000)))
  return request()
}

async function fetchSteamWebApiSchemaForLanguage(
  steamAppId: string,
  apiKey: string,
  language: string
): Promise<Map<string, any>> {
  const url = `https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/?key=${encodeURIComponent(apiKey)}&appid=${encodeURIComponent(steamAppId)}&l=${encodeURIComponent(language)}`

  try {
    const res = await fetchWithTimeout(url, 12000)
    if (!res.ok) {
      console.warn(`[Schema] Steam Web API returned ${res.status} for ${language}`)
      return new Map()
    }
    const json: any = await res.json()
    const achievements = json?.game?.availableGameStats?.achievements
    if (!Array.isArray(achievements)) return new Map()

    const out = new Map<string, any>()
    for (const a of achievements) {
      const name = String(a?.name || '').trim()
      if (!name) continue
      out.set(name, a)
    }
    return out
  } catch (err) {
    console.warn(`[Schema] Steam Web API fetch error (${language}):`, err instanceof Error ? err.name : 'request failed')
    return new Map()
  }
}

type GlobalAchievementPercent = {
  name: string
  percent: number
}

async function fetchGlobalAchievementPercentagesList(steamAppId: string): Promise<GlobalAchievementPercent[]> {
  const url = `https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/?gameid=${encodeURIComponent(steamAppId)}`

  try {
    const res = await fetchWithTimeout(url, 10000)
    if (!res.ok) {
      console.warn(`[Schema] Global stats HTTP ${res.status} for appid=${steamAppId}`)
      return []
    }
    const json: any = await res.json()
    const arr = json?.achievementpercentages?.achievements
    if (!Array.isArray(arr)) return []

    const out: GlobalAchievementPercent[] = []
    for (const it of arr) {
      const name = String(it?.name || '').trim()
      const percent = it?.percent == null || it.percent === '' ? NaN : Number(it.percent)
      if (name && Number.isFinite(percent) && percent >= 0 && percent <= 100) {
        out.push({ name, percent })
      }
    }
    return out
  } catch {
    return []
  }
}

async function fetchGlobalAchievementPercentages(steamAppId: string): Promise<Map<string, number>> {
  const items = await fetchGlobalAchievementPercentagesList(steamAppId)
  return new Map(items.map((it) => [it.name, it.percent]))
}

async function fetchSteamWebApiSchema(steamAppId: string, apiKey: string, language: string): Promise<AchievementSchemaItem[]> {
  console.log(`[Schema] Fetching Steam Web API schema for appid=${steamAppId}`)

  const [localized, en, percentages] = await Promise.all([
    fetchSteamWebApiSchemaForLanguage(steamAppId, apiKey, language),
    language === 'english' ? Promise.resolve(new Map<string, any>()) : fetchSteamWebApiSchemaForLanguage(steamAppId, apiKey, 'english'),
    fetchGlobalAchievementPercentages(steamAppId)
  ])

  console.log(`[Schema] Steam Web API results: ${language}=${localized.size}, EN=${en.size}, percentages=${percentages.size}`)

  // Prefer the configured language, then English.
  const merged = new Map<string, AchievementSchemaItem>()

  const processEntry = (apiName: string, entry: any, isPrimary: boolean) => {
    const id = String(apiName || '').trim()
    if (!id) return

    const displayName = String(entry?.displayName || '').trim()
    const description = String(entry?.description || '').trim()
    const icon = entry?.icon ? formatSteamCdnIconUrl(steamAppId, String(entry.icon)) : ''
    const percent = percentages.get(id)
    const hidden = entry?.hidden != null ? Boolean(entry.hidden) : undefined

    const existing = merged.get(id)
    if (!existing) {
      merged.set(id, {
        id,
        name: displayName || id,
        description: description || undefined,
        iconUrl: icon || undefined,
        percent: Number.isFinite(percent) ? percent : undefined,
        hidden
      })
    } else if (!isPrimary) {
      // Fill missing from secondary language
      merged.set(id, {
        ...existing,
        name: existing.name === id ? displayName || id : existing.name,
        description: existing.description || description || undefined,
        iconUrl: existing.iconUrl || icon || undefined,
        percent: existing.percent ?? (Number.isFinite(percent) ? percent : undefined),
        hidden: existing.hidden ?? hidden
      })
    }
  }

  // Process localized entries first, then English.
  for (const [name, entry] of localized) processEntry(name, entry, true)
  for (const [name, entry] of en) processEntry(name, entry, false)

  return Array.from(merged.values())
}

// ========================================
// Steam Community scraping (fallback)
// ========================================

/** Public structured response: retain official IDs, not display order. */
export function parsePlayerServiceSchema(appId: string, payload: any): AchievementSchemaItem[] {
  const raw = payload?.response?.achievements
  if (!Array.isArray(raw)) return []
  const items = new Map<string, AchievementSchemaItem>()
  for (const entry of raw) {
    const id = typeof entry?.internal_name === 'string' ? entry.internal_name.trim() : ''
    if (!id || items.has(id.toUpperCase())) continue
    const rate = String(entry?.player_percent_unlocked ?? '').trim().replace(',', '.')
    const percent = rate ? Number(rate) : NaN
    const hidden = entry?.hidden
    items.set(id.toUpperCase(), {
      id,
      name: String(entry?.localized_name || '').trim() || id,
      description: String(entry?.localized_desc || '').trim() || undefined,
      iconUrl: formatSteamCdnIconUrl(appId, String(entry?.icon || '')) || undefined,
      percent: Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent : undefined,
      hidden: typeof hidden === 'boolean' ? hidden : hidden === 0 || hidden === 1 ? Boolean(hidden) : undefined
    })
  }
  return [...items.values()]
}

async function fetchPlayerServiceSchema(appId: string, language: string): Promise<AchievementSchemaItem[]> {
  try {
    const url = `https://api.steampowered.com/IPlayerService/GetGameAchievements/v1/?appid=${encodeURIComponent(appId)}&language=${encodeURIComponent(language)}`
    const response = await fetchWithTimeout(url)
    if (!response.ok) {
      console.warn(`[Schema] Player Service HTTP ${response.status} for appid=${appId}`)
      return []
    }
    return parsePlayerServiceSchema(appId, await response.json())
  } catch (err) {
    console.warn('[Schema] Player Service request failed:', err instanceof Error ? err.name : 'request failed')
    return []
  }
}

/** Global statistics provide real IDs even when the HTML layout changes. */
export function mergeLegacyCommunitySchema(html: string, global: GlobalAchievementPercent[]): AchievementSchemaItem[] {
  const items = new Map(global.map(entry => [entry.name, { id: entry.name, name: entry.name, percent: entry.percent } as AchievementSchemaItem]))
  const $ = load(html)
  $('.achieveRow').each((_idx, row) => {
    const element = $(row)
    const title = element.find('.achieveTxt h3').first().text().trim() || element.find('h3').first().text().trim()
    const desc = element.find('.achieveTxt h5').first().text().trim() || element.find('h5').first().text().trim()
    const icon = element.find('.achieveImgHolder img').attr('src') || element.find('img').attr('src')
    const explicitId = element.attr('data-achievement-id') || element.attr('data-achievement-name')
    const matches = [...items.keys()].filter(id => explicitId ? id.toUpperCase() === explicitId.toUpperCase() : !!title && normalizeId(id) === normalizeId(title))
    if (matches.length !== 1) return
    const id = matches[0]
    items.set(id, { ...items.get(id)!, name: title || id, description: desc || undefined, iconUrl: icon || undefined })
  })
  return [...items.values()]
}

async function fetchSteamCommunitySchema(appId: string, language: string): Promise<AchievementSchemaItem[]> {
  const global = await fetchGlobalAchievementPercentagesList(appId)
  if (!global.length) return []
  try {
    const res = await fetchWithTimeout(`https://steamcommunity.com/achievements/${encodeURIComponent(appId)}?l=${encodeURIComponent(language)}`, 10000)
    if (res.ok) return mergeLegacyCommunitySchema(await res.text(), global)
    console.warn(`[Schema] Community HTTP ${res.status} for appid=${appId}`)
  } catch (err) {
    console.warn('[Schema] Community lookup failed:', err instanceof Error ? err.name : 'request failed')
  }
  return mergeLegacyCommunitySchema('', global)
}

export async function getAchievementSchema(
  steamAppId: string,
  opts?: { maxAgeMs?: number; forceRefresh?: boolean }
): Promise<AchievementSchemaItem[]> {
  const clean = String(steamAppId || '').trim()
  if (!/^[1-9]\d{0,9}$/.test(clean)) return []
  const communityLocal = readCommunitySchema(clean)
  if (communityLocal.length) return communityLocal
  const language = achievementLanguage()
  const key = `${clean}:${language}`
  const pending = schemaInFlight.get(key)
  if (pending) return pending
  const work = loadAchievementSchema(clean, language, opts)
  schemaInFlight.set(key, work)
  try {
    return await work
  } finally {
    if (schemaInFlight.get(key) === work) schemaInFlight.delete(key)
  }
}

async function loadAchievementSchema(clean: string, language: string, opts?: { maxAgeMs?: number; forceRefresh?: boolean }): Promise<AchievementSchemaItem[]> {
  const maxAgeMs = opts?.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000
  const key = `${clean}:${language}`
  const p = path.join(schemasDir(), `${clean}-${language}.json`)
  const raw = (safeReadJson(p) || safeReadJson(schemaPath(clean))) as CachedSchema | null
  // v2 HTML schemas could contain incorrectly paired IDs.
  const cached = raw?.steamAppId === clean && raw.parserVersion === SCHEMA_CACHE_VERSION &&
    Array.isArray(raw.items) && raw.items.length > 0 ? raw : null
  const apiKey = steamWebApiKey()
  if (!opts?.forceRefresh) {
    if (cached && cached.language === language && Date.now() - cached.fetchedAt <= maxAgeMs) return cached.items
    const failure = recentFailures.get(key)
    if (failure && Date.now() - failure.at < 60_000) return failure.items
  }
  recentFailures.delete(key)

  const communityRemote = await fetchCommunitySchemaRemote(clean)
  if (communityRemote.length) return communityRemote

  let items: AchievementSchemaItem[] = []
  let source: CachedSchema['source'] = 'player-service'
  if (apiKey) {
    items = await fetchSteamWebApiSchema(clean, apiKey, language)
    if (items.length) source = 'web-api'
  }
  if (!items.length) {
    items = await fetchPlayerServiceSchema(clean, language)
    if (!items.length && language !== 'english') items = await fetchPlayerServiceSchema(clean, 'english')
  }
  if (items.length) {
    const global = await fetchGlobalAchievementPercentagesList(clean)
    const found = new Set(items.map(item => item.id.toUpperCase()))
    const missing = global.filter(entry => !found.has(entry.name.toUpperCase()))
    if (!missing.length) {
      try {
        fs.mkdirSync(schemasDir(), { recursive: true })
        const payload: CachedSchema = { steamAppId: clean, fetchedAt: Date.now(), parserVersion: SCHEMA_CACHE_VERSION, language, source, items }
        const tmp = `${p}.${crypto.randomUUID()}.tmp`
        try {
          fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
          fs.renameSync(tmp, p)
        } finally {
          fs.rmSync(tmp, { force: true })
        }
      } catch (err) {
        console.warn('[Schema] Failed to save cache:', err)
      }
      return items
    }
    const old = new Map((cached?.items || []).map(item => [item.id.toUpperCase(), item]))
    items.push(...missing.map(entry => ({
      ...(old.get(entry.name.toUpperCase()) || { id: entry.name, name: entry.name }),
      percent: entry.percent
    })))
  } else if (cached) {
    items = cached.items
    console.warn(`[Schema] Using stale schema for appid=${clean}`)
  } else {
    items = await fetchSteamCommunitySchema(clean, language)
  }
  degradedSchemas.add(items)
  console.warn(`[Schema] Degraded schema for appid=${clean}: ${items.length} items`)
  recentFailures.set(key, { at: Date.now(), items })
  if (recentFailures.size > 256) recentFailures.delete(recentFailures.keys().next().value!)
  return items
}

// ========================================
// Custom schema (user-imported)
// ========================================

function normalizeSchemaItems(raw: any): AchievementSchemaItem[] {
  const items = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : []
  if (!Array.isArray(items)) return []

  const out: AchievementSchemaItem[] = []
  for (const it of items) {
    const id = String(it?.id || it?.apiName || it?.apiname || '').trim()
    const name = String(it?.name || it?.displayName || it?.title || '').trim()
    if (!id || !name) continue
    out.push({
      id,
      name,
      description: it?.description ? String(it.description).trim() : undefined,
      iconUrl: it?.iconUrl || it?.icon ? String(it.iconUrl || it.icon).trim() : undefined,
      percent: typeof it?.percent === 'number' ? it.percent : undefined,
      hidden: typeof it?.hidden === 'boolean' ? it.hidden : undefined
    })
  }

  const seen = new Set<string>()
  return out.filter((it) => {
    const key = normalizeId(it.id)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function getCustomAchievementSchemaForGame(gameUrl: string): AchievementSchemaItem[] | null {
  const url = String(gameUrl || '').trim()
  if (!url) return null

  const p = customSchemaPathForGameUrl(url)
  const cached = safeReadJson(p) as CachedCustomSchema | null
  if (!cached || cached.gameUrl !== url || !Array.isArray(cached.items)) return null
  return normalizeSchemaItems(cached.items)
}

export function setCustomAchievementSchemaForGame(
  gameUrl: string,
  raw: any
): { success: boolean; error?: string; count?: number } {
  const url = String(gameUrl || '').trim()
  if (!url) return { success: false, error: 'gameUrl ausente' }

  const items = normalizeSchemaItems(raw)
  if (!items.length) return { success: false, error: 'Schema inválido (nenhuma conquista válida encontrada)' }

  try {
    fs.mkdirSync(schemasDir(), { recursive: true })
    const p = customSchemaPathForGameUrl(url)
    const payload: CachedCustomSchema = { gameUrl: url, fetchedAt: Date.now(), items }
    fs.writeFileSync(p, JSON.stringify(payload, null, 2), 'utf8')
    return { success: true, count: items.length }
  } catch (e: any) {
    return { success: false, error: e?.message || 'Falha ao salvar schema' }
  }
}

export function clearCustomAchievementSchemaForGame(gameUrl: string): { success: boolean; error?: string } {
  const url = String(gameUrl || '').trim()
  if (!url) return { success: false, error: 'gameUrl ausente' }
  try {
    const p = customSchemaPathForGameUrl(url)
    if (fs.existsSync(p)) fs.rmSync(p, { force: true })
    return { success: true }
  } catch (e: any) {
    return { success: false, error: e?.message || 'Falha ao remover schema' }
  }
}

// Clear cached schema for a specific appid (force refresh on next request)
export function clearCachedSchema(steamAppId: string): boolean {
  const clean = String(steamAppId || '').trim()
  if (!clean) return false
  try {
).test(file)) {
          fs.rmSync(path.join(dir, file), { force: true })
          removed = true
        }
      }
    }
    for (const key of recentFailures.keys()) if (key.startsWith(`${clean}:`)) recentFailures.delete(key)
    return removed
  } catch {
    // ignore
  }
  return false
}
