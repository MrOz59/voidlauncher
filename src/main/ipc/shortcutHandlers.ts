/**
 * IPC Handlers for game shortcuts and for launches requested from outside
 */
import { trustedIpcMain as ipcMain } from './trustedIpc'
import { getGame } from '../db'
import { hasGameShortcut, shortcutsSupported, type ShortcutGame } from '../gameShortcuts'
import { setGameShortcut } from '../gameShortcutSync'
import { takePendingLaunch } from '../launchRequests'
import { isPidAlive } from '../utils'
import type { IpcContext, IpcHandlerRegistrar } from './types'

const GAME_NOT_FOUND = { success: false, error: 'Jogo não encontrado', errorCode: 'game-not-found' }

export const registerShortcutHandlers: IpcHandlerRegistrar = (ctx: IpcContext) => {
  ipcMain.handle('take-launch-request', async () => {
    const gameUrl = takePendingLaunch()
    if (!gameUrl) return null
    const game = getGame(gameUrl) as ShortcutGame | undefined
    const pid = ctx.runningGames.get(gameUrl)?.pid
    return {
      gameUrl,
      title: game?.title || '',
      status: !game ? 'missing' : pid && isPidAlive(pid) ? 'running' : 'ready'
    }
  })

  ipcMain.handle('game-shortcut-status', async (_event, gameUrl: string) => {
    try {
      const game = getGame(gameUrl) as ShortcutGame | undefined
      if (!game) return GAME_NOT_FOUND
      return { success: true, supported: shortcutsSupported(), exists: hasGameShortcut(game) }
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  ipcMain.handle('set-game-shortcut', async (_event, gameUrl: string, enabled: boolean) => {
    try {
      const game = getGame(gameUrl) as ShortcutGame | undefined
      if (!game) return GAME_NOT_FOUND
      await setGameShortcut(game, enabled === true)
      return { success: true, exists: hasGameShortcut(game) }
    } catch (err: any) {
      console.warn('[Shortcut] Failed:', err?.message || err)
      return { success: false, error: err?.message || String(err) }
    }
  })
}
