/**
 * The file a player hands to whoever is helping them.
 *
 * It travels: to a forum, a chat, an issue. So it is written in English
 * whatever language the launcher runs in, and nothing that identifies the
 * person or grants access to anything leaves the machine with it.
 *
 * No Electron here, so the redaction can be tested as plain code.
 */
import type { LaunchFailureAnalysis } from '../shared/launchDiagnostics'
import type { HardwareProfile } from '../shared/hardwareCompatibility'

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

const CLASSIFIED = '[CLASSIFIED]'
const MAX_TEXT_CHARS = 500_000
const MAX_DEPTH = 12
const MAX_ENTRIES = 500

export type SupportRedactionContext = {
  homeDir?: string | null
  userDataDir?: string | null
  tempDir?: string | null
}

/** Object keys whose value is dropped whatever it holds. */
const SECRET_KEY = /(?:pass(?:word|wd|phrase)|^pass$|token|secret|cookie|authorization|api[_-]?key|access[_-]?key|private[_-]?key|credential|vpnConfig|user[_-]?name|player[_-]?name|nickname|e-?mail)/i

const VALUE = `(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'|[^\\s,;"'&}]+)`
const SECRET_NAME = '[\\w-]{0,40}(?:pass(?:word|wd|phrase)|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)s?'
const IDENTITY_NAME = '(?:user[_ -]?name|user[_-]?id|logname|player[_-]?(?:name|id)|nick(?:name)?|persona[_-]?name|computername|hostname|e-?mail|steam[_-]?id(?:64)?)'

/**
 * Launch arguments that carry a person or their address. The multiplayer fixes
 * put both there (`-peerId NAME:connectIP:10.0.0.2 -userId 42 -username NAME`).
 */
const PRIVATE_FLAG = [
  '(?:pass',
  '[\\w-]{0,30}(?:password|passwd|token|secret|api[_-]?key)',
  '(?:[a-z]+[_-])?(?:name|user(?:[_-]?(?:name|id))?|player(?:[_-]?(?:name|id))?|nick(?:name)?|e-?mail|steam[_-]?id(?:64)?|peer[_-]?id)',
  '(?:[a-z]+[_-]|peer|connect|server|bind|local|remote)?(?:ip|address|host(?:name)?))'
].join('|')

const PATTERNS: Array<[RegExp, string]> = [
  [/\bmagnet:\?[^\s"']+/gi, CLASSIFIED],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+:[^/@\s]+@/gi, `$1${CLASSIFIED}@`],
  [/([?&](?:key|signature|sig|auth|code)=)[^&#\s"']+/gi, `$1${CLASSIFIED}`],

  // The whole header: a cookie is a list, and every entry of it is a session.
  [/\b((?:set-)?cookie["']?\s*[:=]\s*)[^\r\n]+/gi, `$1${CLASSIFIED}`],
  [/\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(?:basic|bearer|digest|negotiate)\s+)?[^\s"',;]+/gi, `$1${CLASSIFIED}`],
  [/\b(bearer\s+)(?!\[)[A-Za-z0-9._~+/=-]+/gi, `$1${CLASSIFIED}`],

  // A flag followed by another flag is a switch ("-host -windowed"), not a value.
  [new RegExp(`(?<=^|[\\s"'])((?:--?|\\+|/)${PRIVATE_FLAG}(?:=|\\s+(?![-+]{1,2}[a-z])))("[^"\\r\\n]*"|'[^'\\r\\n]*'|[^\\s"']+)`, 'gim'), `$1${CLASSIFIED}`],
  [new RegExp(`\\b(${SECRET_NAME}["']?\\s*[:=]\\s*)${VALUE}`, 'gi'), `$1${CLASSIFIED}`],
  [new RegExp(`\\b(${IDENTITY_NAME}["']?\\s*[:=]\\s*)${VALUE}`, 'gi'), `$1${CLASSIFIED}`],
  // Wine has channels written as "err:user:…", so a bare "user:" needs the space.
  [new RegExp(`\\b(user["']?\\s*(?:=|:\\s)\\s*)${VALUE}`, 'gi'), `$1${CLASSIFIED}`],

  [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, CLASSIFIED],

  // Steam identities: 64-bit id, [U:1:n], and the folder named after the account.
  [/\b7656119\d{10}\b/g, CLASSIFIED],
  [/\[U:1:\d+\]/gi, CLASSIFIED],
  [/([\\/]userdata[\\/]+)\d{4,}/gi, `$1${CLASSIFIED}`],

  [/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, CLASSIFIED],
  [/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d{1,5})?\b/g, CLASSIFIED],

  // Anyone's home, in either slash and as many of them as Wine's log escapes to
  // (`L"Z:\\home\\alice"`). A name may hold spaces as long as a path follows it.
  [/([\\/]+(?:home|users)[\\/]+)(?!\[|(?:steamuser|public)\b)(?:[^\\/\s"'<>|:*?]+(?: [^\\/\s"'<>|:*?]+){0,3}(?=[\\/])|[^\\/\s"'<>|:*?,;)\]]+)/gi, '$1[USER]'],
  // Removable drives are mounted under the name of whoever is logged in.
  [/((?:^|[\s"'=(,;:])[\\/]+(?:run[\\/]+)?media[\\/]+)(?!\[)[^\\/\s"']+/gim, '$1[USER]']
]

function isIpv6(candidate: string): boolean {
  const halves = candidate.split('::')
  if (halves.length > 2) return false
  const groups = halves.flatMap((half) => (half ? half.split(':') : []))
  if (!groups.length || !groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return false
  return halves.length === 2 ? groups.length <= 7 : groups.length === 8
}

/** Matched loosely and then checked: timestamps and Wine thread ids look alike. */
function redactIpv6(text: string): string {
  return text.replace(/(?<![\w:.])\[?((?:[0-9a-f]{0,4}:){2,8}[0-9a-f]{0,4})(?:%\w+)?(?:\](?::\d{1,5})?)?(?![\w:])/gi, (match, address) =>
    isIpv6(address) ? CLASSIFIED : match
  )
}

/** A known directory, however its separators were written. */
function directoryPattern(directory: string): RegExp | null {
  const segments = directory.split(/[\\/]+/).filter(Boolean)
  if (!segments.length || directory.length < 3) return null
  const body = segments.map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+')
  const root = /^[\\/]/.test(directory) ? '[\\\\/]+' : ''
  // Not a piece of another path, and not the start of a longer name.
  return new RegExp(`(?<![\\w.\\])-])${root}${body}(?![\\w-])`, 'gi')
}

export function redactSupportText(value: unknown, context: SupportRedactionContext = {}): string {
  let text = String(value ?? '').slice(0, MAX_TEXT_CHARS)

  // Most specific first: the launcher's data usually lives inside the home.
  const directories: Array<[string | null | undefined, string]> = [
    [context.userDataDir, '[USER_DATA]'],
    [context.homeDir, '[HOME]'],
    [context.tempDir, '[TEMP]']
  ]
  for (const [directory, replacement] of directories) {
    const pattern = directory ? directoryPattern(directory) : null
    if (pattern) text = text.replace(pattern, replacement)
  }

  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement)
  return redactIpv6(text)
}

/** Recursively prepares data for a support report without credentials or user paths. */
export function redactSupportValue(value: unknown, context: SupportRedactionContext = {}, depth = 0): unknown {
  if (depth > MAX_DEPTH) return '[TRUNCATED]'
  if (typeof value === 'string') return redactSupportText(value, context)
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value
  if (Array.isArray(value)) return value.slice(0, MAX_ENTRIES).map((item) => redactSupportValue(item, context, depth + 1))
  if (typeof value !== 'object') return redactSupportText(value, context)

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .slice(0, MAX_ENTRIES)
      .map(([key, child]) => [key, SECRET_KEY.test(key) ? CLASSIFIED : redactSupportValue(child, context, depth + 1)])
  )
}

// ---------------------------------------------------------------------------
// English
// ---------------------------------------------------------------------------

/** Headings the launcher writes into a log. Everything else there is evidence. */
export const LOG_HEADINGS: Array<[string, string]> = [
  ['conteudo intermediario omitido para manter o inicio e o fim do log', 'intermediate content omitted to preserve the beginning and end of the log'],
  ['Proton log: eventos importantes recentes', 'Proton log: recent important events'],
  ['Launcher stdout/stderr: inicio preservado', 'Launcher stdout/stderr: preserved beginning'],
  ['Proton log: tail filtrado', 'Proton log: filtered tail'],
  ['caracteres intermediarios omitidos', 'intermediate characters omitted'],
  ['Launcher stdout/stderr: recente', 'Launcher stdout/stderr: recent output']
]

/**
 * Sentences collectGameDiagnostics writes for the Diagnostics tab. The test for
 * this file checks that each one still exists in the code that produces it, so
 * rewording one there fails here instead of quietly going untranslated.
 */
export const DIAGNOSTIC_PHRASES: Array<[string, string]> = [
  ['Arquivos Steamworks e EOS detectados; EOS tem prioridade para evitar injetar overlay Steam em jogo Epic.', 'Steamworks and EOS files detected; EOS takes priority to avoid injecting the Steam Overlay into an Epic game.'],
  ['Sem loja detectada; o launcher não vai injetar overlay Steam nem EOS automaticamente.', 'No store detected; the launcher will not inject the Steam or EOS overlay automatically.'],
  ['Gamescope detectado; integração de overlay pode mudar conforme o backend e flags usadas.', 'Gamescope detected; overlay integration may vary depending on the backend and flags used.'],
  ['Sessão Wayland detectada; overlays podem depender de Vulkan layer e compositor.', 'Wayland session detected; overlays may depend on the Vulkan layer and compositor.'],
  ['Jogo parece Steam, mas nenhum AppID confiável foi encontrado para o overlay.', 'The game appears to be from Steam, but no reliable AppID was found for the overlay.'],
  ['AppID Steam foi ignorado porque o jogo foi classificado como Epic/EOS.', 'The Steam AppID was ignored because the game was classified as Epic/EOS.'],
  ['Overlay Steam desativado nas opções Proton deste jogo.', 'Steam Overlay disabled in this game\'s Proton options.'],
  ['Nenhum marcador confiável de Steam/Epic encontrado.', 'No reliable Steam/Epic marker found.'],
  ['EOS overlay não encontrado; instale Legendary ou permita o launcher baixar/ativar no primeiro launch', 'EOS overlay not found; install Legendary or allow the launcher to download and enable it on first launch'],
  ['Jogo detectado como Epic/EOS; Steam Overlay não será injetado', 'Game detected as Epic/EOS; Steam Overlay will not be injected'],
  ['Não será iniciado porque este jogo não foi classificado como Steam', 'It will not be started because this game was not classified as Steam'],
  ['Necessário para Shift+Tab funcionar de forma confiável', 'Required for Shift+Tab to work reliably'],
  ['Sem AppID Steam/OnlineFix detectado ou toggle desligado', 'No Steam/OnlineFix AppID detected, or the toggle is disabled'],
  ['Checagem relevante apenas quando Steam Overlay é usado', 'This check is relevant only when Steam Overlay is used'],
  ['Não encontrado no diretório do jogo', 'Not found in the game directory'],
  ['Será criado automaticamente', 'Will be created automatically'],
  ['Comando steam não encontrado no PATH', 'steam command not found in PATH'],
  ['Comando steam disponível:', 'steam command available:'],
  ['EOS overlay encontrado:', 'EOS overlay found:'],
  ['AppID do overlay:', 'Overlay AppID:'],
  ['Steam está ativo', 'Steam is running'],
  ['Não necessário para este jogo', 'Not required for this game'],
  ['64-bit ausente', '64-bit missing'],
  ['32-bit ausente', '32-bit missing'],
  ['ambiente desconhecido', 'unknown environment'],
  ['Ambiente X11/padrão', 'X11/default environment'],
  ['sessão desconhecida', 'unknown session'],
  ['Pasta de instalação', 'Installation directory'],
  ['Executável', 'Executable'],
  ['Runtime Proton', 'Proton runtime'],
  ['Prefixo Wine', 'Wine prefix'],
  ['Cliente Steam', 'Steam client'],
  ['Steam rodando', 'Steam running'],
  ['Decisão de overlay', 'Overlay decision'],
  ['Sessão gráfica', 'Display session'],
  ['Não configurada', 'Not configured'],
  ['Não configurado', 'Not configured'],
  ['Não encontrado', 'Not found'],
  ['Falha ao ler OnlineFix.ini', 'Failed to read OnlineFix.ini'],
  ['Limpar estado de execução preso', 'Clear stale running state'],
  ['Definir executável detectado', 'Set detected executable'],
  ['Definir runtime Proton detectado', 'Set detected Proton runtime'],
  ['Recriar opções Proton inválidas', 'Rebuild invalid Proton options'],
  ['O JSON salvo está quebrado e será substituído pelos padrões seguros', 'The saved JSON is invalid and will be replaced with safe defaults'],
  ['Salvar opções Proton padrão', 'Save default Proton options'],
  ['Cria uma configuração explícita para evitar divergência entre UI e launch', 'Creates an explicit configuration to prevent differences between the UI and launch behavior'],
  ['Criar prefixo dedicado', 'Create dedicated prefix'],
  ['Cria/atualiza o prefixo Wine deste jogo em background', 'Creates or updates this game\'s Wine prefix in the background'],
  ['Salvar Steam AppID real do OnlineFix', 'Save the real Steam AppID from OnlineFix'],
  ['Iniciar Steam para overlay', 'Start Steam for the overlay'],
  ['Abre o Steam em modo silencioso para melhorar a chance do Shift+Tab funcionar', 'Starts Steam silently to improve the chance of Shift+Tab working']
]

/** The same, for sentences with a value in the middle. */
const DIAGNOSTIC_PATTERNS: Array<[RegExp, string]> = [
  [/OnlineFix\.ini contém Epic Product ID \(([^)]+)\)\./g, 'OnlineFix.ini contains an Epic Product ID ($1).'],
  [/OnlineFix\.ini contém Steam AppID \(([^)]+)\)\./g, 'OnlineFix.ini contains a Steam AppID ($1).'],
  [/Arquivos EOS detectados \(([^)]+)\)\./g, 'EOS files detected ($1).'],
  [/Arquivos Steamworks detectados \(([^)]+)\)\./g, 'Steamworks files detected ($1).'],
  [/EOS overlay ainda não instalado; Legendary disponível em (.+?) e o launch pode instalar\/ativar/g, 'EOS overlay is not installed yet; Legendary is available at $1 and the launcher can install or enable it'],
  [/Não necessário para overlay desativado/g, 'Not required because the overlay is disabled'],
  [/Não necessário para overlay Epic\/EOS/g, 'Not required for the Epic/EOS overlay'],
  [/PID (\d+) não está mais ativo/g, 'PID $1 is no longer active'],
  [/^sessão /, 'session '],
  [/ -> nenhum:/g, ' -> none:']
]

/** Diagnostics fields that hold launcher-written prose rather than user data. */
const PROSE_KEY = /^(?:label|detail|reason|error|warnings)$/

function replaceAll(text: string, phrases: Array<[string, string]>): string {
  return phrases.reduce((result, [source, target]) => result.split(source).join(target), text)
}

export function translateLogHeadings(log: string): string {
  return replaceAll(log, LOG_HEADINGS)
}

export function translateDiagnosticText(value: string): string {
  const phrased = replaceAll(value, DIAGNOSTIC_PHRASES)
  return DIAGNOSTIC_PATTERNS.reduce((text, [pattern, target]) => text.replace(pattern, target), phrased)
}

export function translateDiagnostics(value: unknown, depth = 0, prose = false): unknown {
  if (depth > MAX_DEPTH) return '[TRUNCATED]'
  if (typeof value === 'string') return prose ? translateDiagnosticText(value) : value
  if (Array.isArray(value)) return value.map((item) => translateDiagnostics(item, depth + 1, prose))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([key, child]) => [key, translateDiagnostics(child, depth + 1, PROSE_KEY.test(key))])
  )
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export type SupportReportInput = {
  generatedAt: Date
  launcher: { version: string; electron?: string; node?: string }
  system: { platform: string; architecture: string; release: string; hardware: HardwareProfile | null }
  diagnostics: unknown
  lastLaunchFailure: {
    capturedAt: number
    analysis: LaunchFailureAnalysis
    logPath?: string | null
    logText: string
  } | null
}

export function buildSupportReport(input: SupportReportInput, context: SupportRedactionContext): unknown {
  const failure = input.lastLaunchFailure
  return redactSupportValue({
    kind: 'voidlauncher.support-report',
    schemaVersion: 1,
    generatedAt: input.generatedAt.toISOString(),
    privacy: {
      redacted: true,
      note: 'Credentials, network addresses, personal identifiers, and personal directories were redacted automatically. Non-sensitive launch arguments were preserved.'
    },
    launcher: input.launcher,
    system: input.system,
    diagnostics: translateDiagnostics(input.diagnostics),
    lastLaunchFailure: failure
      ? {
          capturedAt: new Date(failure.capturedAt).toISOString(),
          analysis: failure.analysis,
          logPath: failure.logPath || null,
          log: translateLogHeadings(failure.logText)
        }
      : null
  }, context)
}
