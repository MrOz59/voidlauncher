/** Reads what this machine is made of. Evaluating it lives in hardwareCompatibility.ts. */
import os from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import si from 'systeminformation'
import { freeSpaceBytes, toGigabytes } from '../diskSpace'
import { normalizeHardwareText } from './hardwareScores'
import type { GraphicsAdapter, HardwareProfile } from '../../shared/hardwareCompatibility'

const HARDWARE_CACHE_MS = 10 * 60 * 1000
/** A probe that timed out or came back empty is worth asking again soon. */
const INCOMPLETE_CACHE_MS = 30 * 1000
const COMMAND_TIMEOUT_MS = 4000
const PROBE_TIMEOUT_MS = 10000
const BYTES_PER_GB = 1024 ** 3
const execFileAsync = promisify(execFile)

type BaseProfile = Omit<HardwareProfile, 'storageFreeGb'>

let hardwareCache: { expiresAt: number; profile: BaseProfile } | null = null
let hardwareRequest: Promise<BaseProfile> | null = null

/**
 * systeminformation shells out to whatever the platform has (PowerShell,
 * lspci, nvidia-smi); a driver in a bad state can leave one of those hanging,
 * and the store page must not wait on it forever.
 */
async function probe<T>(request: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([request.catch(() => null), timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function commandOutput(command: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(command, args, { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024 })
    return String(stdout || '')
  } catch {
    return ''
  }
}

/** The retail name, without the driver details Mesa and NVIDIA append to it. */
export function cleanGpuName(value: string): string {
  return String(value || '')
    .replace(/\((?:r|tm)\)|[™®]/gi, '')
    .replace(/\/PCIe.*$/i, '')
    .replace(/\s*\([^()]*\)\s*$/, '')
    .replace(/^Mesa\s+(?:DRI\s+)?/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Same card, however much of the vendor each source writes out. */
function gpuKey(model: string): string {
  return normalizeHardwareText(cleanGpuName(model))
    .replace(/\b(?:nvidia|amd|ati|intel|corporation|advanced micro devices|inc|geforce|radeon|graphics)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || normalizeHardwareText(model)
}

export function parseVulkanGraphics(output: string): GraphicsAdapter[] {
  const devices: GraphicsAdapter[] = []
  let current: { model: string; type: string; driver?: string } | null = null

  const finish = () => {
    if (current?.model && !/TYPE_(?:CPU|VIRTUAL_GPU)$/i.test(current.type)) {
      devices.push({ model: current.model, ...(current.driver ? { driverVersion: current.driver } : {}) })
    }
    current = null
  }

  for (const line of output.split(/\r?\n/)) {
    if (/^GPU\d+:\s*$/.test(line.trim())) {
      finish()
      current = { model: '', type: '' }
      continue
    }
    if (!current) continue
    const field = line.match(/^\s*(deviceName|deviceType|driverVersion)\s*=\s*(.+)$/)
    if (!field) continue
    const value = field[2].trim()
    if (field[1] === 'deviceName') current.model = cleanGpuName(value)
    else if (field[1] === 'deviceType') current.type = value
    else current.driver = value
  }
  finish()
  return devices
}

export function parseGlxGraphics(output: string): GraphicsAdapter | null {
  const rawModel = output.match(/^\s*Device:\s*(.+?)(?:\s+\(0x[0-9a-f]+\))?\s*$/im)?.[1]
    || output.match(/^OpenGL renderer string:\s*(.+)$/im)?.[1]
  if (!rawModel || /\b(?:llvmpipe|softpipe|swiftshader|software rasterizer)\b/i.test(rawModel)) return null

  // Integrated graphics report system memory here, which is not VRAM.
  const unified = /^\s*Unified memory:\s*yes/im.test(output)
  const memoryMb = Number(output.match(/^\s*(?:Dedicated video memory|Video memory):\s*(\d+)\s*MB/im)?.[1])
  return {
    model: cleanGpuName(rawModel),
    ...(!unified && memoryMb >= 1024 ? { vramGb: memoryMb / 1024 } : {})
  }
}

/** Mesa often knows the retail GPU name even when PCI IDs only identify its chip family. */
async function collectLinuxGraphics(): Promise<GraphicsAdapter[]> {
  if (process.platform !== 'linux') return []
  const [vulkanOutput, glxOutput] = await Promise.all([
    commandOutput('vulkaninfo', ['--summary']),
    commandOutput('glxinfo', ['-B'])
  ])
  const vulkan = parseVulkanGraphics(vulkanOutput)
  const glx = parseGlxGraphics(glxOutput)
  if (!vulkan.length) return glx ? [glx] : []

  // OpenGL describes one card and Vulkan lists them all: on a hybrid laptop,
  // giving the integrated GPU's memory to the dedicated one is worse than
  // having no figure.
  const match = glx && vulkan.find((adapter) => gpuKey(adapter.model) === gpuKey(glx.model))
  if (match && glx.vramGb) match.vramGb = glx.vramGb
  return vulkan
}

type SystemController = Awaited<ReturnType<typeof si.graphics>>['controllers'][number]

/** `vram` is in MB on every platform. */
export function controllerVramGb(controller: Pick<SystemController, 'vram'>): number | undefined {
  const megabytes = Number(controller.vram || 0)
  // Linux drivers sometimes expose only a 256 MB PCI BAR as "VRAM" for a modern
  // dedicated card, and Windows' AdapterRAM is a 32-bit field that stops at
  // 4095 MB. Neither is the card's capacity, and taking one at face value would
  // report a capable GPU as below minimum.
  if (megabytes < 1024 || Math.floor(megabytes) === 4095) return undefined
  return megabytes / 1024
}

function uniqueAdapters(adapters: GraphicsAdapter[]): GraphicsAdapter[] {
  return adapters
    .filter((adapter, index, all) => all.findIndex((item) => gpuKey(item.model) === gpuKey(adapter.model)) === index)
    .sort((a, b) => (b.vramGb || 0) - (a.vramGb || 0))
}

/** Names from the graphics stack, with whatever the PCI-level probe adds to them. */
export function mergeAdapters(preferred: GraphicsAdapter[], system: GraphicsAdapter[]): GraphicsAdapter[] {
  if (!preferred.length) return uniqueAdapters(system)
  return uniqueAdapters(preferred.map((adapter) => {
    const known = system.find((item) => gpuKey(item.model) === gpuKey(adapter.model))
    const vendor = adapter.vendor ?? known?.vendor
    const vramGb = adapter.vramGb ?? known?.vramGb
    return { ...adapter, ...(vendor ? { vendor } : {}), ...(vramGb ? { vramGb } : {}) }
  }))
}

function systemAdapters(controllers: SystemController[]): GraphicsAdapter[] {
  return controllers.flatMap((controller) => {
    const model = String(controller.model || controller.name || '').trim()
    if (!model || /^unknown$/i.test(model)) return []
    const vendor = String(controller.vendor || '').trim()
    const driverVersion = String(controller.driverVersion || '').trim()
    const vramGb = controllerVramGb(controller)
    return [{ model, ...(vendor ? { vendor } : {}), ...(vramGb ? { vramGb } : {}), ...(driverVersion ? { driverVersion } : {}) }]
  })
}

async function readBaseProfile(): Promise<BaseProfile> {
  const [cpuInfo, memoryInfo, graphicsInfo, osInfo, linuxGraphics] = await Promise.all([
    probe(si.cpu()),
    probe(si.mem()),
    probe(si.graphics()),
    probe(si.osInfo()),
    collectLinuxGraphics()
  ])

  const fallbackCpu = os.cpus()[0]
  const profile: BaseProfile = {
    platform: process.platform,
    architecture: osInfo?.arch || process.arch,
    osLabel: [osInfo?.distro, osInfo?.release, osInfo?.build].filter(Boolean).join(' ') || `${os.type()} ${os.release()}`,
    cpu: {
      manufacturer: cpuInfo?.manufacturer || undefined,
      brand: cpuInfo?.brand || fallbackCpu?.model || 'Unknown CPU',
      logicalCores: cpuInfo?.cores || os.cpus().length || undefined,
      physicalCores: cpuInfo?.physicalCores || undefined,
      speedGhz: cpuInfo?.speedMax || cpuInfo?.speed || (fallbackCpu?.speed ? fallbackCpu.speed / 1000 : undefined)
    },
    memoryGb: (memoryInfo?.total || os.totalmem()) / BYTES_PER_GB,
    graphics: mergeAdapters(linuxGraphics, systemAdapters(graphicsInfo?.controllers || []))
  }

  const complete = Boolean(cpuInfo && graphicsInfo && profile.graphics.length)
  hardwareCache = { expiresAt: Date.now() + (complete ? HARDWARE_CACHE_MS : INCOMPLETE_CACHE_MS), profile }
  return profile
}

/** The machine, plus the space left where games are installed. */
export async function getHardwareProfile(installPath: string): Promise<HardwareProfile> {
  let base: BaseProfile
  if (hardwareCache && hardwareCache.expiresAt > Date.now()) {
    base = hardwareCache.profile
  } else {
    hardwareRequest = hardwareRequest || readBaseProfile().finally(() => { hardwareRequest = null })
    base = await hardwareRequest
  }

  const freeBytes = freeSpaceBytes(installPath)
  return { ...base, ...(freeBytes === null ? {} : { storageFreeGb: toGigabytes(freeBytes) }) }
}
