/**
 * Which games get a shortcut without being asked one by one.
 *
 * With the option on, every installed game has one except those the player took
 * out of the menu: a shortcut that comes back after being removed is worse than
 * one that was never made.
 */

export function parseOptedOut(raw: unknown): Set<string> {
  try {
    const list = JSON.parse(String(raw || '[]'))
    return new Set(Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

export function shortcutsToCreate<T extends { url: string }>(
  games: T[],
  options: { automatic: boolean; optedOut: Set<string>; isInstalled: (game: T) => boolean; hasShortcut: (game: T) => boolean }
): T[] {
  if (!options.automatic) return []
  return games.filter((game) => options.isInstalled(game) && !options.optedOut.has(game.url) && !options.hasShortcut(game))
}
