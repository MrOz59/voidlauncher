import { useCallback, useState } from 'react'
import { useI18n } from '../../i18n'
import { ipcErrorText } from '../../../shared/ipcErrors'

export type SupportExportMessage = { tone: 'success' | 'error'; text: string }

/** Saving the support report, for every place that offers it. */
export function useSupportExport(gameUrl: string) {
  const { t } = useI18n()
  const [exporting, setExporting] = useState(false)
  const [message, setMessage] = useState<SupportExportMessage | null>(null)

  const exportReport = useCallback(async () => {
    setExporting(true)
    setMessage(null)
    try {
      // Missing when the renderer was hot-reloaded over an older preload.
      const invoke = window.electronAPI.exportGameSupportBundle
      if (typeof invoke !== 'function') throw new Error(t('library.support.restartRequired'))

      const res = await invoke(gameUrl)
      if (res?.canceled) return
      setMessage(res?.success
        ? { tone: 'success', text: t('library.support.exported') }
        : { tone: 'error', text: ipcErrorText(t, res, t('library.support.exportFailed')) })
    } catch (err: any) {
      setMessage({ tone: 'error', text: err?.message || t('library.support.exportFailed') })
    } finally {
      setExporting(false)
    }
  }, [gameUrl, t])

  return { exporting, message, exportReport }
}
