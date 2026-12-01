import type { LaunchFailureAnalysis } from '../shared/launchDiagnostics'

export type RecentLaunchDiagnostic = {
  gameUrl: string
  capturedAt: number
  analysis: LaunchFailureAnalysis
  logText: string
  logPath?: string | null
}

const MAX_RECENT_FAILURES = 20
const recentFailures = new Map<string, RecentLaunchDiagnostic>()

export function rememberLaunchFailure(value: RecentLaunchDiagnostic) {
  recentFailures.delete(value.gameUrl)
  recentFailures.set(value.gameUrl, value)
  while (recentFailures.size > MAX_RECENT_FAILURES) {
    const oldest = recentFailures.keys().next().value
    if (typeof oldest !== 'string') break
    recentFailures.delete(oldest)
  }
}

export function getRecentLaunchFailure(gameUrl: string): RecentLaunchDiagnostic | null {
  return recentFailures.get(gameUrl) || null
}

export function clearRecentLaunchFailure(gameUrl: string) {
  recentFailures.delete(gameUrl)
}
