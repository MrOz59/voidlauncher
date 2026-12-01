export type LaunchDiagnosticCode =
  | 'vulkan-driver'
  | 'directx-translation'
  | 'visual-c-runtime'
  | 'dotnet-runtime'
  | 'missing-library'
  | 'permission-denied'
  | 'architecture-mismatch'
  | 'anti-cheat'
  | 'wine-prefix'
  | 'early-exit'

export type LaunchDiagnosticFinding = {
  code: LaunchDiagnosticCode
  severity: 'error' | 'warning'
  evidence?: string
}

export type LaunchFailureAnalysis = {
  quickFailure: true
  durationMs: number
  exitCode: number | null
  signal: string | null
  primaryCode: LaunchDiagnosticCode
  findings: LaunchDiagnosticFinding[]
  analyzedAt: number
}

export type LaunchAnalysisInput = {
  durationMs: number
  exitCode?: number | null
  signal?: string | null
  output?: string | null
  stoppedByUser?: boolean
  handedOff?: boolean
  /**
   * The game's processes were looked for after the exit and none were left.
   * Without that, a clean exit after two seconds is indistinguishable from a
   * launcher that started the real game and left.
   */
  handoffRuledOut?: boolean
  analyzedAt?: number
}

/** A process gone this soon may have failed to start; later than this, it ran. */
export const QUICK_EXIT_MS = 30_000
/** Too soon for anyone to have quit on purpose. */
const SILENT_EXIT_MS = 5_000
const MAX_OUTPUT_CHARS = 300_000
const MAX_EVIDENCE_CHARS = 240

type Signature = {
  code: Exclude<LaunchDiagnosticCode, 'early-exit'>
  severity: LaunchDiagnosticFinding['severity']
  /** Explains the exit on its own, even when the process reported success. */
  conclusive?: RegExp[]
  /** Common in logs of games that run fine; only worth showing next to an error exit. */
  hints?: RegExp[]
}

// Wine writes the path of whatever needed a DLL in the middle of the sentence,
// so the gap between its name and "not found" is as long as that path.
const signatures: Signature[] = [
  {
    code: 'vulkan-driver',
    severity: 'error',
    conclusive: [
      /VK_ERROR_INCOMPATIBLE_DRIVER/i,
      /no compatible vulkan/i,
      /failed to (?:create|initialize)[^\n]{0,50}vulkan/i
    ],
    hints: [
      /VK_ERROR_INITIALIZATION_FAILED/i,
      /vulkan[^\n]{0,60}(?:not found|failed|unavailable|missing)/i
    ]
  },
  {
    code: 'directx-translation',
    severity: 'error',
    conclusive: [
      /failed to create[^\n]{0,50}(?:d3d|direct3d|dxgi)/i,
      /d3d(?:11|12)?[^\n]{0,60}(?:initialization|creation)[^\n]{0,30}failed/i
    ],
    hints: [/(?:dxvk|vkd3d)[^\n]{0,80}(?:failed|error|not found)/i]
  },
  {
    code: 'visual-c-runtime',
    severity: 'error',
    conclusive: [/Microsoft Visual C\+\+[^\n]{0,80}(?:required|missing|not installed)/i],
    hints: [/(?:vcruntime|msvcp|ucrtbase)\w*\.dll[^\n]{0,400}(?:not found|missing|failed|c0000135)/i]
  },
  {
    code: 'dotnet-runtime',
    severity: 'error',
    conclusive: [/must install (?:or update )?\.NET/i],
    hints: [
      /(?:hostfxr|coreclr|mscoree)\.dll[^\n]{0,400}(?:not found|missing|failed)/i,
      /(?<![\w.])(?:\.NET|dotnet)\b[^\n]{0,80}(?:not found|missing|required|not installed)/i
    ]
  },
  {
    code: 'permission-denied',
    severity: 'error',
    hints: [/permission denied/i, /\bEACCES\b/i, /access is denied/i]
  },
  {
    code: 'architecture-mismatch',
    severity: 'error',
    conclusive: [/bad exe format/i, /exec format error/i],
    hints: [/wrong ELF class/i, /machine type mismatch/i]
  },
  {
    code: 'anti-cheat',
    severity: 'warning',
    hints: [
      /easy anti[- ]?cheat[^\n]{0,100}(?:failed|unsupported|error|not installed)/i,
      /battleye[^\n]{0,100}(?:failed|unsupported|error|not installed)/i,
      /anti[- ]?cheat[^\n]{0,100}(?:unsupported|blocked|failed)/i
    ]
  },
  {
    code: 'wine-prefix',
    severity: 'error',
    conclusive: [/could not load kernel32\.dll/i],
    hints: [
      /wine prefix[^\n]{0,80}(?:invalid|corrupt|failed)/i,
      /wineserver[^\n]{0,80}(?:failed|error|not found)/i
    ]
  },
  {
    code: 'missing-library',
    severity: 'error',
    conclusive: [/Importing dlls for [^\n]{0,400}failed, status c0000135/i],
    hints: [
      /err:module:import_dll[^\n]{0,400}(?:not found|failed)/i,
      /(?:module|library|\.dll|\.so(?:\.\d+)*)[^\n]{0,400}(?:not found|missing)/i,
      /\bc0000135\b/i
    ]
  }
]

const NOISE: RegExp[] = [
  // Steam injects both overlay architectures and the loader routinely logs the
  // rejected half. It must not look like a broken 32/64-bit game.
  /(?:gameoverlayrenderer|steamoverlayvulkanlayer).*(?:wrong ELF class|cannot be preloaded|not found).*ignored/i,
  // Asking for a higher priority than the user is allowed is refused and shrugged off.
  /\b(?:setpriority|renice|nice value)\b.*(?:permission denied|access is denied|EACCES)/i,
  // Wine and DXVK below "err": optional parts being looked for and not found.
  /(?:^|[\s:])(?:trace|fixme|warn):/i
]

function evidenceFor(text: string, pattern: RegExp): string | undefined {
  const match = pattern.exec(text)
  if (!match) return undefined
  const start = text.lastIndexOf('\n', match.index) + 1
  const newline = text.indexOf('\n', match.index)
  const line = text.slice(start, newline < 0 ? text.length : newline).replace(/\s+/g, ' ').trim()
  return line.slice(0, MAX_EVIDENCE_CHARS) || undefined
}

/**
 * Diagnoses a process which disappeared during startup. Intentional stops and
 * launcher hand-offs are explicitly excluded to avoid false alarms, and a
 * process that exits reporting success needs more than a suspicious log line.
 */
export function analyzeQuickLaunchFailure(input: LaunchAnalysisInput): LaunchFailureAnalysis | null {
  const durationMs = Math.max(0, Number(input.durationMs) || 0)
  if (durationMs > QUICK_EXIT_MS || input.stoppedByUser || input.handedOff) return null

  const abnormalExit = (input.exitCode != null && Number(input.exitCode) !== 0) || Boolean(input.signal)
  const output = String(input.output || '')
    .slice(-MAX_OUTPUT_CHARS)
    .split(/\r?\n/)
    .filter((line) => !NOISE.some((pattern) => pattern.test(line)))
    .join('\n')

  const findings: LaunchDiagnosticFinding[] = []
  for (const { code, severity, conclusive = [], hints = [] } of signatures) {
    const matched = [...conclusive, ...(abnormalExit ? hints : [])].find((pattern) => pattern.test(output))
    if (matched) findings.push({ code, severity, evidence: evidenceFor(output, matched) })
  }

  if (!findings.length) {
    const vanished = Boolean(input.handoffRuledOut) && durationMs <= SILENT_EXIT_MS
    if (!abnormalExit && !vanished) return null
    findings.push({ code: 'early-exit', severity: abnormalExit ? 'error' : 'warning' })
  }

  return {
    quickFailure: true,
    durationMs,
    exitCode: input.exitCode == null ? null : Number(input.exitCode),
    signal: input.signal || null,
    primaryCode: findings[0].code,
    findings,
    analyzedAt: input.analyzedAt || Date.now()
  }
}
