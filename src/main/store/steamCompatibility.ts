import type {
  SteamCompatibility,
  SteamCompatibilityCategory,
  SteamCompatibilityItem,
  SteamCompatibilityRating
} from '../../shared/steamCompatibility'

const REQUEST_TIMEOUT_MS = 6000
const MAX_ITEMS = 20

function categoryFromCode(code: number): SteamCompatibilityCategory {
  if (code === 3) return 'verified'
  if (code === 2) return 'playable'
  if (code === 1) return 'unsupported'
  return 'unknown'
}

function mapItems(value: unknown): SteamCompatibilityItem[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, MAX_ITEMS).flatMap((item: any) => {
    const token = String(item?.loc_token || item?.token || '').trim().slice(0, 160)
    if (!token) return []
    const displayType = Number(item?.display_type)
    return [{ token, ...(Number.isFinite(displayType) ? { displayType } : {}) }]
  })
}

function mapRating(category: unknown, items: unknown): SteamCompatibilityRating | undefined {
  if (category === null || category === undefined || category === '') return undefined
  const categoryCode = Number(category)
  if (!Number.isInteger(categoryCode) || categoryCode < 0 || categoryCode > 3) return undefined
  return { category: categoryFromCode(categoryCode), categoryCode, items: mapItems(items) }
}

export function mapSteamCompatibilityReport(payload: any): SteamCompatibility | undefined {
  if (Number(payload?.success) !== 1 || !payload?.results || typeof payload.results !== 'object') return undefined
  const results = payload.results
  const deck = mapRating(results.resolved_category, results.resolved_items)
  const steamOs = mapRating(
    results.steamos_resolved_category ?? results.steam_os_resolved_category,
    results.steamos_resolved_items ?? results.steam_os_resolved_items
  )
  if (!deck && !steamOs) return undefined
  return {
    source: 'valve',
    ...(deck ? { deck } : {}),
    ...(steamOs ? { steamOs } : {})
  }
}

/**
 * Valve's store uses this report to render its public compatibility badges.
 * It is not a documented Web API contract, so failure is intentionally
 * non-fatal and callers must keep working when fields change or disappear.
 *
 * `null` means Valve answered and has no report; `undefined` means it did not
 * answer, which the caller should not remember for as long.
 */
export async function fetchSteamCompatibility(appId: string, language: string): Promise<SteamCompatibility | null | undefined> {
  if (!/^\d+$/.test(appId)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const params = new URLSearchParams({ nAppID: appId, l: language || 'english' })
    const response = await fetch(`https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport?${params}`, {
      signal: controller.signal
    })
    if (!response.ok) return undefined
    return mapSteamCompatibilityReport(await response.json()) ?? null
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
