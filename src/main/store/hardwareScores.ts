/**
 * Rough performance scores for the CPU and GPU names that show up in Steam
 * requirements and in what the machine reports about itself.
 *
 * A name that is not recognised yields no score at all. The caller treats that
 * as "cannot tell", which is the honest answer: a new card guessed from the
 * shape of its model number is how a flagship ends up ranked below a budget one.
 */

/** Lowercase ASCII words separated by single spaces. */
export function normalizeHardwareText(value: unknown): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[™®]|\((?:r|tm)\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

// ---------------------------------------------------------------------------
// Graphics
// ---------------------------------------------------------------------------

/**
 * Approximate raster performance, desktop RTX 3060 = 100. Only meant to be good
 * to within the uncertainty band the caller leaves between "pass" and "fail".
 */
const NVIDIA_SCORES: Record<string, number> = {
  '8800': 4, '9800': 5,
  '430': 3, '450': 10, '460': 14, '470': 17, '480': 20,
  '550 ti': 12, '560': 17, '560 ti': 19, '570': 22, '580': 25,
  '630': 4, '640': 6, '650': 11, '650 ti': 16, '660': 24, '660 ti': 27, '670': 31, '680': 34,
  '710': 3, '730': 5, '740': 8, '750': 19, '750 ti': 22, '760': 28, '770': 36, '780': 45, '780 ti': 54,
  '940': 10, '950': 30, '960': 35, '970': 53, '980': 62, '980 ti': 76,
  '1030': 14, '1050': 30, '1050 ti': 35, '1060': 56, '1070': 74, '1070 ti': 83, '1080': 92, '1080 ti': 118,
  '1630': 33, '1650': 47, '1650 super': 63, '1660': 68, '1660 super': 77, '1660 ti': 78,
  '2050': 45, '2060': 90, '2060 super': 102, '2070': 105, '2070 super': 118, '2080': 125, '2080 super': 132, '2080 ti': 150,
  '3050': 71, '3050 ti': 75, '3060': 100, '3060 ti': 130, '3070': 148, '3070 ti': 157, '3080': 193, '3080 ti': 215, '3090': 219, '3090 ti': 240,
  '4050': 85, '4060': 118, '4060 ti': 143, '4070': 187, '4070 super': 215, '4070 ti': 230, '4070 ti super': 250,
  '4080': 298, '4080 super': 302, '4090': 380,
  '5050': 105, '5060': 140, '5060 ti': 165, '5070': 235, '5070 ti': 290, '5080': 335, '5090': 490
}

const RADEON_RX_SCORES: Record<string, number> = {
  '460': 22, '470': 45, '480': 52, '550': 16, '560': 25, '570': 47, '580': 56, '590': 62,
  '5300': 45, '5500': 58, '5500 xt': 62, '5600': 88, '5600 xt': 96, '5700': 107, '5700 xt': 122,
  '6300': 28, '6400': 36, '6500 xt': 46, '6600': 94, '6600 xt': 113, '6650 xt': 117, '6700': 128, '6700 xt': 142, '6750 xt': 150,
  '6800': 185, '6800 xt': 213, '6900 xt': 228, '6950 xt': 248,
  '7400': 80, '7600': 118, '7600 xt': 125, '7700': 165, '7700 xt': 183, '7800 xt': 215, '7900 gre': 235, '7900 xt': 280, '7900 xtx': 322,
  '9060': 145, '9060 xt': 165, '9070': 265, '9070 gre': 235, '9070 xt': 298
}

/** Radeon R7 / R9. The numbers do not repeat between the two families. */
const RADEON_R_SCORES: Record<string, number> = {
  '240': 6, '250': 9, '260': 16, '260x': 19, '265': 26, '270': 32, '270x': 34, '280': 38, '280x': 45, '285': 43, '290': 57, '290x': 62,
  '360': 17, '370': 28, '380': 44, '380x': 48, '390': 61, '390x': 66
}

/** "HD" is shared by old Radeon cards and Intel graphics; the numbers are not. */
const HD_SCORES: Record<string, number> = {
  // Intel HD / UHD Graphics
  '2000': 1, '2500': 2, '3000': 2, '4000': 4, '4400': 5, '4600': 6, '5000': 6, '5500': 6,
  '520': 7, '530': 8, '610': 5, '620': 8, '630': 9, '730': 9, '750': 11, '770': 13,
  // Radeon HD
  '4850': 8, '4870': 10, '5770': 11, '5850': 17, '5870': 20, '6850': 14, '6870': 17, '6950': 20, '6970': 22,
  '7750': 10, '7770': 14, '7790': 18, '7850': 24, '7870': 29, '7950': 35, '7970': 42
}

const ARC_SCORES: Record<string, number> = {
  a310: 30, a380: 43, a580: 88, a750: 100, a770: 108, b570: 110, b580: 128
}

/** Integrated Radeon graphics, named on their own ("Radeon 780M"). */
const RADEON_MOBILE_SCORES: Record<string, number> = {
  '610m': 6, '660m': 20, '680m': 30, '740m': 18, '760m': 28, '780m': 36, '880m': 40, '890m': 44
}

const VEGA_SCORES: Record<string, number> = { '3': 6, '6': 11, '7': 14, '8': 15, '11': 18, '56': 100, '64': 113 }

const LAPTOP_FACTOR = 0.85
const MAX_Q_FACTOR = 0.75
/** The "M" models, which shared a number with a much faster desktop card. */
const M_SUFFIX_FACTOR = 0.65

export function gpuScores(value: string): number[] {
  const text = normalizeHardwareText(value)
  const scores: number[] = []
  const add = (score: number | undefined, factor = 1) => {
    if (score) scores.push(score * factor)
  }

  // "Quadro RTX 4000" and "RTX 4000 Ada" are not in the table, so workstation
  // cards stay unscored instead of reading as a GeForce of the same number.
  for (const match of text.matchAll(/\b(?:(?:rtx|gtx|gts|gt)\s*|(?:geforce|nvidia)\s+)(\d{3,4})(m\b)?\s*(ti\s*super|ti|super)?\b/g)) {
    const variant = (match[3] || '').replace(/ti\s*super/, 'ti super')
    const key = variant ? `${match[1]} ${variant}` : match[1]
    add(NVIDIA_SCORES[key] ?? NVIDIA_SCORES[match[1]], match[2] ? M_SUFFIX_FACTOR : 1)
  }

  for (const match of text.matchAll(/\brx\s*(\d{3,4})(?:\s*(xtx|xt|gre)|([ms]))?\b/g)) {
    const key = match[2] ? `${match[1]} ${match[2]}` : match[1]
    add(RADEON_RX_SCORES[key] ?? RADEON_RX_SCORES[match[1]], match[3] ? M_SUFFIX_FACTOR : 1)
  }

  // "AMD Radeon 570", with the RX left out.
  for (const match of text.matchAll(/\bradeon\s+(4[678]0|5[5-9]0)\b/g)) add(RADEON_RX_SCORES[match[1]])

  for (const match of text.matchAll(/\br[79]\s*(\d{3})(x)?\b/g)) {
    add(RADEON_R_SCORES[`${match[1]}${match[2] || ''}`] ?? RADEON_R_SCORES[match[1]])
  }

  for (const match of text.matchAll(/\bu?hd\s*(?:graphics\s*)?(\d{3,4})\b/g)) add(HD_SCORES[match[1]])
  for (const match of text.matchAll(/\barc\s*([ab]\d{3})\b/g)) add(ARC_SCORES[match[1]])
  for (const match of text.matchAll(/\bradeon\s+(?:graphics\s+)?(\d{3}m)\b/g)) add(RADEON_MOBILE_SCORES[match[1]])
  for (const match of text.matchAll(/\bvega\s*(\d{1,2})\b/g)) add(VEGA_SCORES[match[1]])
  if (/\biris\s+xe\b/.test(text)) add(18)
  // Steam Deck, as RADV names it.
  if (/\bcustom gpu 0(?:405|932)\b|\bvangogh\b/.test(text)) add(22)

  const factor = /\bmax q\b/.test(text) ? MAX_Q_FACTOR : /\b(?:laptop|notebook|mobile)\b/.test(text) ? LAPTOP_FACTOR : 1
  return scores.map((score) => score * factor)
}

/** Whether the text names a specific card, known to the tables or not. */
export function namesGraphicsModel(value: string): boolean {
  return /\b(?:rtx|gtx|gts|gt|rx|r[79]|arc|u?hd|vega|iris|quadro|titan|geforce|radeon)\b/.test(
    normalizeHardwareText(value).replace(/([a-z])(\d)/g, '$1 $2').replace(/\br ([79])\b/g, 'r$1')
  )
}

// ---------------------------------------------------------------------------
// Processor
// ---------------------------------------------------------------------------

const INTEL_GENERATION = '(?:gen(?:eration)?|geracao|generacion)'
const RYZEN_SERIES_SCORES: Record<number, number> = { 1: 6, 2: 7, 3: 9, 4: 9.5, 5: 12, 6: 13, 7: 15, 8: 16, 9: 18 }

function cpuTierFactor(tier: number): number {
  return tier === 3 ? 0.72 : tier === 7 ? 1.25 : tier === 9 ? 1.5 : 1
}

function cpuSuffixFactor(suffix: string): number {
  if (/^(?:u|y|g\d)/.test(suffix)) return 0.82
  if (/^(?:p|t)/.test(suffix)) return 0.9
  if (/^h(?!x)/.test(suffix)) return 0.93
  return 1
}

function intelGeneration(model: string): number {
  if (model.length === 3) return 1
  if (model.length === 5) return Number(model.slice(0, 2))
  // 1035G1, 1165G7, 1240P, 1360P: four digits, but 10th generation onwards.
  // First-generation parts only ever had three.
  if (model.startsWith('1')) return Number(model.slice(0, 2))
  return Number(model.slice(0, 1))
}

/** A deliberately coarse score. Close calls remain unknown instead of being guessed. */
export function cpuScores(value: string): number[] {
  const text = normalizeHardwareText(value)
  const scores: number[] = []

  for (const match of text.matchAll(/\bi([3579])\s?(\d{3,5})([a-z][a-z0-9]{0,2})?\b/g)) {
    scores.push(intelGeneration(match[2]) * cpuTierFactor(Number(match[1])) * cpuSuffixFactor(match[3] || ''))
  }

  // "i5 4XXX series"
  for (const match of text.matchAll(/\bi([3579])\s?(\d{1,2})x{2,3}\b/g)) {
    scores.push(Number(match[2]) * cpuTierFactor(Number(match[1])))
  }

  for (const match of text.matchAll(new RegExp(`\\bi([3579])\\s+(\\d{1,2})(?:st|nd|rd|th|a)?\\s+${INTEL_GENERATION}\\b`, 'g'))) {
    scores.push(Number(match[2]) * cpuTierFactor(Number(match[1])))
  }

  // "8th Gen Intel Core i5", but not "11th Gen Intel(R) Core(TM) i5-1135G7":
  // there the model number is already a better answer.
  for (const match of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th|a)?\\s+${INTEL_GENERATION}\\s+(?:de\\s+)?(?:intel\\s+)?(?:core\\s+)?i([3579])\\b(?!\\s?\\d{3})`, 'g'))) {
    scores.push(Number(match[1]) * cpuTierFactor(Number(match[2])))
  }

  for (const match of text.matchAll(/\bcore\s+ultra\s+([579])\s+\d{3}([a-z]*)\b/g)) {
    scores.push(18 * cpuTierFactor(Number(match[1])) * cpuSuffixFactor(match[2]))
  }

  for (const match of text.matchAll(/\bryzen\s+([3579])\s+(?:pro\s+)?(\d)\d{3}([a-z][a-z0-9]{0,3})?\b/g)) {
    const series = RYZEN_SERIES_SCORES[Number(match[2])]
    if (series) scores.push(series * cpuTierFactor(Number(match[1])) * cpuSuffixFactor(match[3] || ''))
  }

  for (const match of text.matchAll(/\bfx\s?(\d{4})\b/g)) {
    const model = Number(match[1])
    scores.push(model >= 9000 ? 4.2 : model >= 8000 ? 3.6 : model >= 6000 ? 3.1 : 2.5)
  }

  return scores
}

/** The clock asked for, when the text names no CPU family the clock would not compare with. */
export function requiredClockGhz(value: string): number | null {
  if (/\b(?:i[3579]|ryzen|ultra|xeon|threadripper|fx)\b/.test(normalizeHardwareText(value).replace(/\bfx(?=\d)/g, 'fx '))) return null
  const clocks = [...value.matchAll(/(\d+(?:[.,]\d+)?)\s*ghz/gi)].map((match) => Number(match[1].replace(',', '.')))
  return clocks.length ? Math.min(...clocks) : null
}

const CORE_WORDS: Record<string, number> = { dual: 2, quad: 4, six: 6, hexa: 6, eight: 8, octa: 8 }

/** "Quad-core", "4 cores", "6 núcleos" — for requirements that name no model. */
export function requiredCoreCount(value: string): number | null {
  const match = normalizeHardwareText(value).match(/\b(dual|quad|six|hexa|eight|octa|[2-9]|1[0-9])\s?(?:cores?|nucleos?)\b/)
  return match ? CORE_WORDS[match[1]] ?? Number(match[1]) : null
}
