import React from 'react'
import { AlertTriangle, FileJson, Settings2, Terminal, X } from 'lucide-react'
import type { LaunchFailureAnalysis } from '../../../shared/launchDiagnostics'
import { useI18n } from '../../i18n'
import { useModalA11y } from '../../hooks/useModalA11y'
import { useSupportExport } from './useSupportExport'

export interface LaunchFailureModalProps {
  gameUrl: string
  title: string
  analysis: LaunchFailureAnalysis
  onOpenLogs: () => void
  onOpenDiagnostics: () => void
  onClose: () => void
}

export function LaunchFailureModal({
  gameUrl,
  title,
  analysis,
  onOpenLogs,
  onOpenDiagnostics,
  onClose
}: LaunchFailureModalProps) {
  const { t } = useI18n()
  const dialogRef = useModalA11y<HTMLDivElement>(onClose)
  const { exporting, message, exportReport } = useSupportExport(gameUrl)
  const seconds = Math.max(0.1, analysis.durationMs / 1000).toFixed(1)

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal launch-failure-modal"
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="launch-failure-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="config-modal-body">
          <div className="launch-failure-header">
            <div className="launch-failure-icon"><AlertTriangle size={24} /></div>
            <div>
              <p className="eyebrow">{t('library.launchDiagnostics.eyebrow')}</p>
              <h3 id="launch-failure-title">{t('library.launchDiagnostics.title', { title })}</h3>
              <p>{t('library.launchDiagnostics.subtitle', { seconds })}</p>
            </div>
            <button className="config-close-btn" onClick={onClose} title={t('common.close')} aria-label={t('common.close')}>
              <X size={16} />
            </button>
          </div>

          <div className="launch-failure-findings">
            {analysis.findings.map((finding, index) => (
              <div className={`launch-failure-finding launch-failure-finding--${finding.severity}`} key={`${finding.code}-${index}`}>
                <AlertTriangle size={16} />
                <div>
                  <strong>{t(`library.launchDiagnostics.finding.${finding.code}.title`)}</strong>
                  <p>{t(`library.launchDiagnostics.finding.${finding.code}.action`)}</p>
                  {finding.evidence ? <code>{finding.evidence}</code> : null}
                </div>
              </div>
            ))}
          </div>

          <p className="launch-failure-disclaimer">{t('library.launchDiagnostics.disclaimer')}</p>
          {message ? <div className={`support-export-message is-${message.tone}`} role="status">{message.text}</div> : null}

          <div className="launch-failure-actions">
            <button className="btn ghost" onClick={onOpenLogs}>
              <Terminal size={15} /> {t('library.launchDiagnostics.openLogs')}
            </button>
            <button className="btn ghost" onClick={onOpenDiagnostics}>
              <Settings2 size={15} /> {t('library.launchDiagnostics.openDiagnostics')}
            </button>
            <button className="btn primary" onClick={exportReport} disabled={exporting}>
              <FileJson size={15} /> {exporting ? t('library.support.exporting') : t('library.support.export')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
