import { httpDownloadLimiter, normalizeLimitKbps, type BandwidthLimits } from './bandwidth'
import { getSetting } from './db'
import { setTorrentSpeedLimits } from './downloader'

export function readBandwidthLimits(): BandwidthLimits {
  return {
    downloadKbps: normalizeLimitKbps(getSetting('download_limit_kbps')),
    uploadKbps: normalizeLimitKbps(getSetting('upload_limit_kbps'))
  }
}

/** At startup and whenever the setting changes; downloads in progress follow along. */
export function applyBandwidthLimits(): void {
  const limits = readBandwidthLimits()
  httpDownloadLimiter.setLimitKbps(limits.downloadKbps)
  void setTorrentSpeedLimits(limits)
}
