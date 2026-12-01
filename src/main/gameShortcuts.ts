/**
 * Games in the system's application menu, the one the Super or Windows key opens.
 *
 * On Linux every launched game already gets a hidden entry there: it is how the
 * desktop finds an icon and a name for the game's window. A shortcut is that
 * same entry made visible.
 */
import { app, nativeImage, net, shell } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { extractGameIdFromUrl } from './db'
import { launchGameArguments } from './launchRequests'
import { slugify } from './utils'
import { buildDesktopEntry, desktopEntryValue } from './utils/desktopEntry'

const SHORTCUT_MARKER = 'X-VoidLauncher-Shortcut'
const ICON_SIZE = 256
const ICON_TIMEOUT_MS = 8000
const ICON_MAX_BYTES = 10 * 1024 * 1024

export type ShortcutGame = {
  url: string
  title?: string | null
  image_url?: string | null
  executable_path?: string | null
  steam_app_id?: string | null
}

export function shortcutsSupported(): boolean {
  return process.platform === 'linux' || process.platform === 'win32'
}

/** How to start this launcher again. An AppImage's own path is a mount that is gone by then. */
export function launcherCommand(): string[] {
  const appImage = String(process.env.APPIMAGE || '').trim()
  if (appImage) return [appImage]
  // Unpackaged, Electron is started with a script: its folder alone is not an app it can open.
  return app.isPackaged ? [process.execPath] : [process.execPath, path.join(__dirname, 'main.js')]
}

export function gameDesktopId(gameUrl: string, title?: string | null): string {
  const id = extractGameIdFromUrl(gameUrl) || slugify(title || gameUrl)
  return `voidlauncher-game-${id}`.replace(/[^a-zA-Z0-9_.-]/g, '-')
}

function applicationsDir(): string {
  return path.join(os.homedir(), '.local', 'share', 'applications')
}

function menuEntryPath(game: ShortcutGame): string {
  return path.join(applicationsDir(), `${gameDesktopId(game.url, game.title)}.desktop`)
}

/** A folder of its own in the Start menu. */
function startMenuDir(): string {
  return path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'VoidLauncher')
}

function startMenuShortcutPath(game: ShortcutGame): string {
  const name = String(game.title || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim()
  return path.join(startMenuDir(), `${name.slice(0, 80) || gameDesktopId(game.url, game.title)}.lnk`)
}

function shortcutIconPath(game: ShortcutGame): string {
  return path.join(app.getPath('userData'), 'shortcut-icons', `${gameDesktopId(game.url, game.title)}.png`)
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function exists(file: string | null): boolean {
  return Boolean(file) && fs.existsSync(file as string)
}

/** Banners are wide and icons are not, so the middle of the banner is what shows. */
async function buildShortcutIcon(game: ShortcutGame): Promise<string | null> {
  const source = String(game.image_url || '').trim()
  if (!source) {
    fs.rmSync(shortcutIconPath(game), { force: true })
    return null
  }

  try {
    let image = nativeImage.createEmpty()
    if (source.startsWith('file://')) {
      image = nativeImage.createFromPath(fileURLToPath(source))
    } else if (/^https?:\/\//i.test(source)) {
      const response = await net.fetch(source, { signal: AbortSignal.timeout(ICON_TIMEOUT_MS) })
      if (!response.ok) return null
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.length > ICON_MAX_BYTES) return null
      image = nativeImage.createFromBuffer(bytes)
    }
    if (image.isEmpty()) return null

    const { width, height } = image.getSize()
    const side = Math.min(width, height)
    const icon = image
      .crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
      .resize({ width: ICON_SIZE, height: ICON_SIZE, quality: 'best' })

    const target = shortcutIconPath(game)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, icon.toPNG())
    return target
  } catch (err: any) {
    console.warn('[Shortcut] Could not build an icon:', err?.message || err)
    return null
  }
}

/** Each launch works out the window class the game really uses, which the database alone does not know. */
function knownWmClass(game: ShortcutGame): string | null {
  const current = readText(menuEntryPath(game))
  return current && desktopEntryValue(current, 'StartupWMClass')
}

function entryContent(game: ShortcutGame, options: { icon: string; visible: boolean; wmClass?: string | null }): string {
  const desktopId = gameDesktopId(game.url, game.title)
  const exeName = game.executable_path ? path.basename(game.executable_path, path.extname(game.executable_path)) : desktopId
  const appId = String(game.steam_app_id || '')
  const wmClass = options.wmClass || (/^\d+$/.test(appId) ? `steam_app_${appId}` : exeName)

  return buildDesktopEntry({
    name: game.title || 'VoidLauncher Game',
    exec: [...launcherCommand(), ...launchGameArguments(game.url)],
    icon: options.icon,
    startupWmClass: wmClass,
    hidden: !options.visible,
    extra: {
      'X-KDE-StartupWMClass': wmClass,
      'X-VoidLauncher-GameId': desktopId,
      ...(options.visible ? { [SHORTCUT_MARKER]: 'true' } : {})
    }
  })
}

function localIcon(game: ShortcutGame): string {
  const source = String(game.image_url || '')
  if (!source.startsWith('file://')) return 'voidlauncher'
  try {
    return fileURLToPath(source)
  } catch {
    return 'voidlauncher'
  }
}

/** Called on every launch, so it must not hide a shortcut the player asked for. */
export function writeGameWindowEntry(game: ShortcutGame, wmClass?: string | null): void {
  if (process.platform !== 'linux') return
  try {
    const file = menuEntryPath(game)
    const current = readText(file)
    const visible = current !== null && desktopEntryValue(current, SHORTCUT_MARKER) === 'true'
    const icon = visible && exists(shortcutIconPath(game)) ? shortcutIconPath(game) : localIcon(game)
    const content = entryContent(game, { icon, visible, wmClass })
    if (current === content) return
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  } catch (err) {
    console.warn('[Launch] Failed to write per-game desktop entry:', err)
  }
}

export function hasGameShortcut(game: ShortcutGame): boolean {
  if (process.platform === 'win32') return exists(startMenuShortcutPath(game))
  if (process.platform !== 'linux') return false
  const current = readText(menuEntryPath(game))
  return current !== null && desktopEntryValue(current, SHORTCUT_MARKER) === 'true'
}

function startMenuShortcut(game: ShortcutGame): Electron.ShortcutDetails {
  const [target, ...args] = launcherCommand()
  return {
    target,
    args: [...args, ...launchGameArguments(game.url)].map((arg) => `"${arg.replace(/"/g, '')}"`).join(' '),
    description: String(game.title || 'VoidLauncher'),
    icon: exists(game.executable_path || null) ? String(game.executable_path) : process.execPath,
    iconIndex: 0
  }
}

export async function createGameShortcut(game: ShortcutGame): Promise<void> {
  if (process.platform === 'win32') {
    fs.mkdirSync(startMenuDir(), { recursive: true })
    if (!shell.writeShortcutLink(startMenuShortcutPath(game), 'create', startMenuShortcut(game))) {
      throw new Error('Windows refused to create the shortcut')
    }
    return
  }

  if (process.platform !== 'linux') throw new Error('Shortcuts are not supported on this system')
  const icon = (await buildShortcutIcon(game)) || localIcon(game)
  fs.mkdirSync(applicationsDir(), { recursive: true })
  fs.writeFileSync(menuEntryPath(game), entryContent(game, { icon, visible: true, wmClass: knownWmClass(game) }))
}

/** Points an existing shortcut at this launcher, and gives it the icon it could not have when it was made. */
export async function refreshGameShortcut(game: ShortcutGame): Promise<void> {
  if (process.platform === 'win32') {
    const wanted = startMenuShortcut(game)
    const current = shell.readShortcutLink(startMenuShortcutPath(game))
    if (current.target !== wanted.target || current.args !== wanted.args) await createGameShortcut(game)
    return
  }
  if (!exists(shortcutIconPath(game))) await buildShortcutIcon(game)
  writeGameWindowEntry(game, knownWmClass(game))
}

/** `forget` also drops the hidden entry, for a game that is being uninstalled. */
export function removeGameShortcut(game: ShortcutGame, options: { forget?: boolean } = {}): void {
  if (process.platform === 'win32') {
    fs.rmSync(startMenuShortcutPath(game), { force: true })
    try { fs.rmdirSync(startMenuDir()) } catch { /* other games are still in it */ }
    return
  }
  if (process.platform !== 'linux') return

  fs.rmSync(shortcutIconPath(game), { force: true })
  if (options.forget) fs.rmSync(menuEntryPath(game), { force: true })
  else if (exists(menuEntryPath(game))) {
    fs.writeFileSync(menuEntryPath(game), entryContent(game, { icon: localIcon(game), visible: false, wmClass: knownWmClass(game) }))
  }
}
