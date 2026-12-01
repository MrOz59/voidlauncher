/**
 * Compares a machine with the requirements a Steam page states.
 *
 * Pure: the machine comes in as a profile (see hardwareProfile.ts), so every
 * rule here can be tested against hardware nobody on the team owns.
 */
import { cpuScores, gpuScores, namesGraphicsModel, normalizeHardwareText, requiredClockGhz, requiredCoreCount } from './hardwareScores'
import type {
  GameRequirements,
  HardwareCompatibilityResult,
  HardwareComponent,
  HardwareProfile,
  RequirementCheck,
  RequirementCheckStatus,
  RequirementRow,
  RequirementTierEvaluation
} from '../../shared/hardwareCompatibility'

/** What decides whether a game runs well. Everything else only qualifies it. */
const PERFORMANCE_COMPONENTS = new Set<HardwareComponent>(['cpu', 'memory', 'gpu'])

/** At or above this share of the requirement counts as meeting it… */
const PASS_RATIO = 0.9
/** …and only below this one counts as missing it. In between is "cannot tell". */
const FAIL_RATIO = 0.72

/**
 * Integrated graphics and firmware take their share before the system sees the
 * rest: a 16 GB laptop that hands 2 GB to its GPU reports under 14.
 */
const MEMORY_TOLERANCE = 0.15
const VRAM_TOLERANCE_GB = 0.25

const LABELS: Array<[Exclude<HardwareComponent, 'architecture' | 'other'>, RegExp]> = [
  ['os', /^(?:os|so|sistema operacional|sistema operativo|operating system)$/],
  ['cpu', /^(?:processor|processador|procesador|processore|processeur|cpu)$/],
  ['memory', /^(?:memory|memoria|ram)$/],
  ['gpu', /^(?:graphics|graphics? card|video|video card|gpu|graficos|grafica|tarjeta grafica|placa de video)$/],
  ['storage', /^(?:storage|hard drive|hard disk space|disk space|armazenamento|espaco em disco|almacenamiento|spazio su disco)$/],
  ['directx', /^directx(?: version)?$/]
]

export function classifyRequirement(row: RequirementRow): HardwareComponent {
  if (!String(row.label || '').trim()) {
    return /\b(?:64 bits?|x64|x86 64)\b/.test(normalizeHardwareText(row.value)) ? 'architecture' : 'other'
  }
  const label = normalizeHardwareText(row.label)
  return LABELS.find(([, pattern]) => pattern.test(label))?.[0] ?? 'other'
}

function capacityValuesGb(value: string): number[] {
  return [...value.matchAll(/(\d+(?:[.,]\d+)?)\s*(tb|gb|gib|mb|mib)\b/gi)].map((match) => {
    const unit = match[2].toLowerCase()
    const megabytes = unit.startsWith('m')
    // "1,024 MB" is a thousands separator; nobody asks for a thousandth of one.
    const digits = megabytes && /[.,]\d{3}$/.test(match[1]) ? match[1].replace(/[.,]/, '') : match[1].replace(',', '.')
    const amount = Number.parseFloat(digits)
    return unit === 'tb' ? amount * 1024 : megabytes ? amount / 1024 : amount
  })
}

function formatGb(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} GB`
}

/** Requirements list alternatives ("GTX 1060 / RX 580"), so the least of them is enough. */
function compareScores(detected: number[], required: number[]): RequirementCheckStatus {
  if (!detected.length || !required.length) return 'unknown'
  const ratio = Math.max(...detected) / Math.min(...required)
  if (ratio >= PASS_RATIO) return 'pass'
  return ratio < FAIL_RATIO ? 'fail' : 'unknown'
}

function compareCpu(profile: HardwareProfile, required: string): RequirementCheckStatus {
  const requiredScores = cpuScores(required)
  if (requiredScores.length) return compareScores(cpuScores(profile.cpu.brand), requiredScores)

  const cores = requiredCoreCount(required)
  if (!cores) {
    // "2 GHz": a slower clock proves nothing about a newer CPU, so it never fails.
    const clock = requiredClockGhz(required)
    return clock && profile.cpu.speedGhz && profile.cpu.speedGhz >= clock ? 'pass' : 'unknown'
  }
  if (!profile.cpu.physicalCores) return 'unknown'
  if (profile.cpu.physicalCores >= cores) return 'pass'
  // Six modern cores outrun the eight of the CPU the publisher had in mind.
  return profile.cpu.physicalCores * 2 <= cores ? 'fail' : 'unknown'
}

function compareGpu(profile: HardwareProfile, required: string): RequirementCheckStatus {
  const requiredVram = capacityValuesGb(required)
  const knownVram = profile.graphics.flatMap((adapter) => adapter.vramGb || [])
  const vramKnown = requiredVram.length > 0 && knownVram.length > 0
  const enoughVram = vramKnown && Math.max(...knownVram) + VRAM_TOLERANCE_GB >= Math.min(...requiredVram)
  if (vramKnown && !enoughVram) return 'fail'

  // "2 GB of VRAM" and nothing else: the memory is the requirement.
  if (enoughVram && !namesGraphicsModel(required)) return 'pass'
  return compareScores(profile.graphics.flatMap((adapter) => gpuScores(adapter.model)), gpuScores(required))
}

/** The oldest Windows a text accepts: "Windows 7/8/10" is satisfied by 7. */
function windowsVersion(value: string): number | null {
  const mentioned = value.match(/windows[^]*$/i)?.[0]
  if (!mentioned) return null
  const versions = [...mentioned.matchAll(/(?<![\d.])(11|10|8\.1|8|7)(?![\d]|\.\d)|\b(vista|xp)\b/gi)]
    .map((match) => (match[2] ? (/xp/i.test(match[2]) ? 5 : 6) : Number(match[1])))
  return versions.length ? Math.min(...versions) : null
}

/** What is installed names itself once, up front ("Microsoft Windows 11 Pro 10.0.22631"). */
function installedWindowsVersion(label: string): number | null {
  const match = label.match(/windows\s*(11|10|8\.1|8|7)\b/i)
  return match ? Number(match[1]) : null
}

function compareArchitecture(profile: HardwareProfile): RequirementCheckStatus {
  if (profile.architecture === 'x64') return 'pass'
  return profile.architecture === 'arm64' ? 'unknown' : 'fail'
}

function compareOs(profile: HardwareProfile, required: string): RequirementCheckStatus {
  const needsWindows = /\bwindows\b/i.test(required)
  if (needsWindows && profile.platform !== 'win32') return 'unknown'

  if (needsWindows) {
    const requiredVersion = windowsVersion(required)
    const installed = installedWindowsVersion(profile.osLabel)
    if (requiredVersion && !installed) return 'unknown'
    if (requiredVersion && installed && installed < requiredVersion) return 'fail'
  }

  if (/\b(?:64[-\s]?bits?|x64|x86[-\s]?64)\b/i.test(required)) return compareArchitecture(profile)
  return needsWindows ? 'pass' : 'unknown'
}

function compareMemory(profile: HardwareProfile, required: string): RequirementCheckStatus {
  const amounts = capacityValuesGb(required)
  if (!amounts.length) return 'unknown'
  return profile.memoryGb + Math.max(0.5, amounts[0] * MEMORY_TOLERANCE) >= amounts[0] ? 'pass' : 'fail'
}

function compareStorage(profile: HardwareProfile, required: string): RequirementCheckStatus {
  const amounts = capacityValuesGb(required)
  if (!amounts.length || profile.storageFreeGb === undefined) return 'unknown'
  return profile.storageFreeGb >= amounts[0] ? 'pass' : 'fail'
}

const COMPARATORS: Partial<Record<HardwareComponent, (profile: HardwareProfile, required: string) => RequirementCheckStatus>> = {
  architecture: compareArchitecture,
  os: compareOs,
  cpu: compareCpu,
  gpu: compareGpu,
  memory: compareMemory,
  storage: compareStorage
}

function detectedValue(component: HardwareComponent, profile: HardwareProfile): string | undefined {
  switch (component) {
    case 'architecture': return profile.architecture
    case 'os': return profile.osLabel
    case 'cpu': return profile.cpu.brand
    case 'memory': return formatGb(profile.memoryGb)
    case 'gpu': return profile.graphics.map((adapter) => adapter.model).join(' / ') || undefined
    case 'storage': return profile.storageFreeGb === undefined ? undefined : formatGb(profile.storageFreeGb)
    default: return undefined
  }
}

function evaluateRow(row: RequirementRow, index: number, profile: HardwareProfile): RequirementCheck[] {
  const component = classifyRequirement(row)
  if (component === 'other') return []
  const status = COMPARATORS[component]?.(profile, row.value) ?? 'unknown'
  return [{ index, component, status, required: row.value, detected: detectedValue(component, profile) }]
}

export function evaluateRequirementTier(rows: RequirementRow[], profile: HardwareProfile): RequirementTierEvaluation {
  const checks = rows.flatMap((row, index) => evaluateRow(row, index, profile))
  const count = (status: RequirementCheckStatus) => checks.filter((check) => check.status === status).length

  // Free space is shown on its own row, but it is not a property of the
  // machine: it comes back by deleting something.
  const deciding = checks.filter((check) =>
    PERFORMANCE_COMPONENTS.has(check.component)
    || check.component === 'architecture'
    // On Linux a Windows row is always "cannot tell"; Proton is what answers it.
    || (check.component === 'os' && profile.platform === 'win32')
  )

  let status: RequirementCheckStatus = 'unknown'
  if (deciding.some((check) => check.status === 'fail')) status = 'fail'
  // Publishers who skip the recommended block leave only "requires a 64-bit
  // processor" in it. Meeting that says nothing about how the game will run.
  else if (
    deciding.some((check) => PERFORMANCE_COMPONENTS.has(check.component))
    && deciding.every((check) => check.status === 'pass')
  ) status = 'pass'

  return { status, checks, passCount: count('pass'), failCount: count('fail'), unknownCount: count('unknown') }
}

function coversCpuAndGpu(tier: RequirementTierEvaluation): boolean {
  return (['cpu', 'gpu'] as const).every((component) => tier.checks.some((check) => check.component === component))
}

function lowStorage(tiers: Array<RequirementTierEvaluation | undefined>, profile: HardwareProfile): HardwareCompatibilityResult['lowStorage'] {
  const check = tiers.flatMap((tier) => tier?.checks || []).find((entry) => entry.component === 'storage')
  if (check?.status !== 'fail' || profile.storageFreeGb === undefined) return undefined
  return { requiredGb: capacityValuesGb(check.required)[0], freeGb: profile.storageFreeGb }
}

export function evaluateHardwareCompatibility(requirements: GameRequirements, profile: HardwareProfile): HardwareCompatibilityResult {
  const minimum = requirements.minimum?.length ? evaluateRequirementTier(requirements.minimum, profile) : undefined
  const recommended = requirements.recommended?.length ? evaluateRequirementTier(requirements.recommended, profile) : undefined
  const storage = lowStorage([minimum, recommended], profile)

  let status: HardwareCompatibilityResult['status'] = 'unknown'
  if (minimum?.status === 'fail') status = 'below-minimum'
  // A recommended block that skips the CPU or the GPU cannot vouch for a
  // minimum one that names them and could not be compared.
  else if (recommended?.status === 'pass' && (minimum?.status !== 'unknown' || coversCpuAndGpu(recommended))) status = 'recommended'
  else if (minimum?.status === 'pass') status = 'minimum'

  return {
    status,
    profile,
    ...(minimum ? { minimum } : {}),
    ...(recommended ? { recommended } : {}),
    ...(storage ? { lowStorage: storage } : {})
  }
}
