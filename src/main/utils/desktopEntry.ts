/**
 * Writing freedesktop .desktop files.
 * https://specifications.freedesktop.org/desktop-entry-spec/latest/
 */

/** A value of type string: one line, backslashes escaped. */
export function desktopString(value: string): string {
  return String(value || '').replace(/\\/g, '\\\\').replace(/[\r\n]+/g, ' ').trim()
}

/**
 * One argument of an Exec line. It is unescaped twice, first as a string and
 * then as a quoted argument, and a bare % starts a field code — which every
 * percent-encoded store address is full of.
 */
export function desktopExecArgument(value: string): string {
  const quoted = String(value || '').replace(/[\r\n]+/g, ' ').replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%')
  return `"${quoted.replace(/\\/g, '\\\\')}"`
}

export function buildDesktopEntry(entry: {
  name: string
  exec: string[]
  icon: string
  comment?: string
  startupWmClass?: string
  hidden?: boolean
  extra?: Record<string, string>
}): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${desktopString(entry.name)}`,
    ...(entry.comment ? [`Comment=${desktopString(entry.comment)}`] : []),
    `Exec=${entry.exec.map(desktopExecArgument).join(' ')}`,
    `Icon=${desktopString(entry.icon)}`,
    'Terminal=false',
    'Categories=Game;',
    ...(entry.startupWmClass ? [`StartupWMClass=${desktopString(entry.startupWmClass)}`] : []),
    ...Object.entries(entry.extra || {}).map(([key, value]) => `${key}=${desktopString(value)}`),
    ...(entry.hidden ? ['NoDisplay=true'] : []),
    ''
  ].join('\n')
}

export function desktopEntryValue(content: string, key: string): string | null {
  const line = content.split(/\r?\n/).find((candidate) => candidate.startsWith(`${key}=`))
  return line ? line.slice(key.length + 1) : null
}
