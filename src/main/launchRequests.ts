/**
 * "Start this game" arriving from outside the window: a shortcut, or a second
 * copy of the launcher that found this one already running.
 *
 * The renderer does the launching, so a game opened from a shortcut gets the
 * same status, errors and save sync as one opened from its card. It collects the
 * request when it is ready, because on a cold start that is seconds later.
 */

const LAUNCH_FLAG = '--launch-game-url'

/** Only a web address, and only as a lookup key: the launch itself requires it to be in the library. */
function cleanGameUrl(value: unknown): string | null {
  const text = String(value ?? '').trim()
  return text.length <= 2048 && /^https?:\/\/\S+$/i.test(text) ? text : null
}

/** Accepts `--launch-game-url URL` and `--launch-game-url=URL`. */
export function parseLaunchGameUrl(argv: unknown): string | null {
  if (!Array.isArray(argv)) return null
  for (let index = 0; index < argv.length; index++) {
    const arg = String(argv[index])
    if (arg === LAUNCH_FLAG) return cleanGameUrl(argv[index + 1])
    if (arg.startsWith(`${LAUNCH_FLAG}=`)) return cleanGameUrl(arg.slice(LAUNCH_FLAG.length + 1))
  }
  return null
}

export function launchGameArguments(gameUrl: string): string[] {
  return [LAUNCH_FLAG, gameUrl]
}

let pendingGameUrl: string | null = null

export function setPendingLaunch(gameUrl: string | null): void {
  pendingGameUrl = gameUrl
}

/** Hands the request over once. */
export function takePendingLaunch(): string | null {
  const gameUrl = pendingGameUrl
  pendingGameUrl = null
  return gameUrl
}
