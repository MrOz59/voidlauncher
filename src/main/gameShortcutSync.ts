/** Keeps the menu in step with the library. See shortcutPolicy.ts for who gets a shortcut. */
import fs from 'fs'
import { getAllGames, getGame, getSetting, setSetting } from './db'
import { createGameShortcut, hasGameShortcut, refreshGameShortcut, removeGameShortcut, shortcutsSupported, type ShortcutGame } from './gameShortcuts'
import { parseOptedOut, shortcutsToCreate } from './shortcutPolicy'

const AUTOMATIC_KEY = 'auto_game_shortcuts'
const OPTED_OUT_KEY = 'game_shortcut_opt_out'

type InstalledGame = ShortcutGame & { install_path?: string | null }

export function automaticShortcuts(): boolean {
  return getSetting(AUTOMATIC_KEY) === 'true'
}

export function setAutomaticShortcuts(enabled: boolean): void {
  if (enabled === automaticShortcuts()) return
  setSetting(AUTOMATIC_KEY, enabled ? 'true' : 'false')
  if (!enabled) return
  // Turning it on asks for all of them, whatever was taken out before.
  setSetting(OPTED_OUT_KEY, '[]')
  void syncGameShortcuts()
}

function setOptedOut(gameUrl: string, optedOut: boolean): void {
  const urls = parseOptedOut(getSetting(OPTED_OUT_KEY))
  if (urls.has(gameUrl) === optedOut) return
  if (optedOut) urls.add(gameUrl)
  else urls.delete(gameUrl)
  setSetting(OPTED_OUT_KEY, JSON.stringify([...urls]))
}

/** The player's own choice for one game. */
export async function setGameShortcut(game: ShortcutGame, enabled: boolean): Promise<void> {
  if (enabled) await createGameShortcut(game)
  else removeGameShortcut(game)
  setOptedOut(game.url, !enabled)
}

export function forgetGameShortcut(game: ShortcutGame): void {
  removeGameShortcut(game, { forget: true })
  setOptedOut(game.url, false)
}

/** After a new title or banner: the shortcut may be filed under the old one. */
export async function updateGameShortcut(before: ShortcutGame | undefined): Promise<void> {
  if (!before || !hasGameShortcut(before)) return
  const after = getGame(before.url) as ShortcutGame | undefined
  if (!after) return
  removeGameShortcut(before, { forget: true })
  await createGameShortcut(after)
}

let running: Promise<void> | null = null
let runAgain = false

async function syncOnce(): Promise<void> {
  const games = getAllGames() as InstalledGame[]
  const isInstalled = (game: InstalledGame) => Boolean(game.install_path) && fs.existsSync(String(game.install_path))

  // The launcher may have moved, or be a newer AppImage with another name.
  for (const game of games.filter((item) => hasGameShortcut(item))) {
    try {
      await refreshGameShortcut(game)
    } catch (err: any) {
      console.warn('[Shortcut] Could not refresh', game.title, err?.message || err)
    }
  }

  const missing = shortcutsToCreate(games, {
    automatic: automaticShortcuts(),
    optedOut: parseOptedOut(getSetting(OPTED_OUT_KEY)),
    isInstalled,
    hasShortcut: hasGameShortcut
  })
  for (const game of missing) {
    // Icons take a moment each; the game may have been uninstalled meanwhile.
    if (!getGame(game.url)) continue
    try {
      await createGameShortcut(game)
    } catch (err: any) {
      console.warn('[Shortcut] Could not create', game.title, err?.message || err)
    }
  }
}

/** One at a time; a call made meanwhile gets another pass, since it may be about a newer game. */
export function syncGameShortcuts(): Promise<void> {
  if (!shortcutsSupported()) return Promise.resolve()
  if (running) {
    runAgain = true
    return running
  }
  running = (async () => {
    do {
      runAgain = false
      await syncOnce()
    } while (runAgain)
  })().catch((err: any) => {
    console.warn('[Shortcut] Sync failed:', err?.message || err)
  }).finally(() => {
    running = null
  })
  return running
}
