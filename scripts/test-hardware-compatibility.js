const assert = require('node:assert/strict')

const { classifyRequirement, evaluateHardwareCompatibility } = require('../dist/main/store/hardwareCompatibility.js')
const { cpuScores, gpuScores } = require('../dist/main/store/hardwareScores.js')
const { cleanGpuName, controllerVramGb, mergeAdapters, parseGlxGraphics, parseVulkanGraphics } = require('../dist/main/store/hardwareProfile.js')

const requirements = {
  minimum: [
    { value: 'Requires a 64-bit processor and operating system' },
    { label: 'OS', value: 'Windows 10 64-bit' },
    { label: 'Processor', value: 'i5 8th gen or AMD equivalent' },
    { label: 'Memory', value: '12 GB RAM' },
    { label: 'Graphics', value: 'GTX 1060 6GB or AMD equivalent' },
    { label: 'DirectX', value: 'Version 11' },
    { label: 'Storage', value: '31 GB available space' }
  ],
  recommended: [
    { value: 'Requires a 64-bit processor and operating system' },
    { label: 'OS', value: 'Windows 10/11 (64-bit)' },
    { label: 'Processor', value: 'i7 13th gen' },
    { label: 'Memory', value: '16 GB RAM' },
    { label: 'Graphics', value: 'RTX 2070 Super' },
    { label: 'DirectX', value: 'Version 11' },
    { label: 'Storage', value: '31 GB available space' }
  ]
}

function profile(overrides = {}) {
  return {
    platform: 'win32',
    architecture: 'x64',
    osLabel: 'Microsoft Windows 11 Pro',
    cpu: { brand: 'AMD Ryzen 7 5800X', logicalCores: 16, physicalCores: 8 },
    memoryGb: 31.8,
    graphics: [{ vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 3070', vramGb: 8 }],
    storageFreeGb: 200,
    ...overrides
  }
}

assert.equal(classifyRequirement({ label: 'Memória', value: '16 GB RAM' }), 'memory')
assert.equal(classifyRequirement({ label: 'Placa de vídeo', value: 'RTX 2060' }), 'gpu')
assert.equal(classifyRequirement({ value: 'Requer processador e sistema operacional de 64 bits' }), 'architecture')
assert.ok(
  Math.max(...cpuScores('AMD Ryzen 7 5700X 8-Core Processor')) > Math.max(...cpuScores('Intel Core i3 (4ª geração) ou AMD equivalente')),
  'localized CPU generations should be comparable'
)

const recommended = evaluateHardwareCompatibility(requirements, profile())
assert.equal(recommended.status, 'recommended')
assert.equal(recommended.minimum.status, 'pass')
assert.equal(recommended.recommended.status, 'pass')
assert.equal(recommended.recommended.checks.find((check) => check.component === 'directx').status, 'unknown')

const minimum = evaluateHardwareCompatibility(requirements, profile({
  cpu: { brand: 'Intel Core i5-8400', logicalCores: 6, physicalCores: 6 },
  memoryGb: 12,
  graphics: [{ vendor: 'NVIDIA', model: 'NVIDIA GeForce GTX 1060 6GB', vramGb: 6 }]
}))
assert.equal(minimum.status, 'minimum')
assert.equal(minimum.minimum.status, 'pass')
assert.equal(minimum.recommended.status, 'fail')

const belowMinimum = evaluateHardwareCompatibility(requirements, profile({
  cpu: { brand: 'Intel Core i5-6500', logicalCores: 4, physicalCores: 4 },
  memoryGb: 8,
  graphics: [{ vendor: 'NVIDIA', model: 'NVIDIA GeForce GTX 750', vramGb: 2 }]
}))
assert.equal(belowMinimum.status, 'below-minimum')
assert.equal(belowMinimum.minimum.status, 'fail')

const unknown = evaluateHardwareCompatibility(requirements, profile({
  cpu: { brand: 'AMD Custom APU 0405', logicalCores: 8, physicalCores: 4 },
  graphics: [{ vendor: 'AMD', model: 'AMD Radeon Graphics' }]
}))
assert.equal(unknown.status, 'unknown')
assert.equal(unknown.minimum.status, 'unknown')

const proton = evaluateHardwareCompatibility(requirements, profile({
  platform: 'linux',
  osLabel: 'Fedora Linux 43'
}))
assert.equal(proton.status, 'recommended', 'a Windows OS row should not hide a conclusive hardware result on Proton')

const rx6700Requirements = {
  minimum: [
    { label: 'Processador', value: 'Intel Core i3 (4ª geração) ou AMD equivalente' },
    { label: 'Memória', value: '4 GB de RAM' },
    { label: 'Placa de vídeo', value: 'NVIDIA GeForce GTX 1650 (4GB) / AMD Radeon RX 5500 XT (4GB)' }
  ],
  recommended: [
    { label: 'Processador', value: 'Intel Core i5 (6th gen) or AMD Ryzen 3' },
    { label: 'Memória', value: '8 GB de RAM' },
    { label: 'Placa de vídeo', value: 'NVIDIA GTX 1050 Ti / AMD RX 560 or better' }
  ]
}
const rx6700 = evaluateHardwareCompatibility(rx6700Requirements, profile({
  platform: 'linux',
  osLabel: 'CachyOS rolling',
  cpu: { brand: 'Ryzen 7 5700X 8-Core Processor', logicalCores: 16, physicalCores: 8 },
  graphics: [{
    vendor: 'Advanced Micro Devices, Inc. [AMD/ATI]',
    model: 'Navi 22 [Radeon RX 6700/6700 XT/6750 XT / 6800M/6850M XT]'
  }]
}))
assert.equal(rx6700.status, 'recommended')
assert.equal(rx6700.minimum.checks.find((check) => check.component === 'gpu').status, 'pass')

// --- GPU ranking -----------------------------------------------------------

const gpu = (name) => Math.max(0, ...gpuScores(name))
const ordered = (score, names) => names.reduce((previous, name) => {
  assert.ok(score(name) > score(previous), `${name} should rank above ${previous}`)
  return name
})
ordered(gpu, ['Radeon RX 6400', 'Radeon RX 6500 XT', 'Radeon RX 6600', 'Radeon RX 6700 XT', 'Radeon RX 6800', 'Radeon RX 6900 XT', 'Radeon RX 9070 XT'])
ordered(gpu, ['GeForce GTX 960M', 'GeForce GTX 960', 'GTX 1060 6GB', 'RTX 3060 Laptop GPU', 'RTX 3060', 'RTX 4070', 'RTX 4070 SUPER', 'RTX 4070 Ti', 'RTX 4070 Ti SUPER'])
ordered(gpu, ['Radeon RX 6400', 'GeForce RTX 3060', 'Radeon RX 9070 XT'])
assert.ok(gpu('GeForce GTX 1060 with Max-Q Design') < gpu('GTX 1060'))
assert.ok(gpu('Intel(R) HD Graphics 4000') > 0)
assert.equal(gpu('Intel(R) Arc(TM) A770 Graphics'), gpu('Arc A770'))
assert.equal(gpu('RTX2070Super'), gpu('NVIDIA GeForce RTX 2070 SUPER'))
for (const name of ['NVIDIA RTX 4000 Ada', 'Quadro RTX 4000', 'AMD Radeon Graphics', 'GeForce RTX 9999', 'Full HD 1080p display']) {
  assert.deepEqual(gpuScores(name), [], `${name} should stay unscored`)
}

// --- CPU ranking -----------------------------------------------------------

const cpu = (name) => Math.max(0, ...cpuScores(name))
ordered(cpu, ['Intel Core i5-2500K', 'Intel Core i5-8400', 'Intel Core i5-1240P', 'Intel Core i7-1360P', 'Intel Core i7-13700K'])
assert.ok(cpu('Intel(R) Core(TM) i7-1165G7 @ 2.80GHz') > cpu('Intel Core i5-8400'))
assert.ok(cpu('AMD Ryzen 7 7800X3D 8-Core Processor') > cpu('AMD Ryzen 5 5600X'))
assert.equal(cpu('8th Gen Intel Core i5'), cpu('i5 8th gen'))
assert.equal(cpu('Intel Core i3 4XXX series'), cpu('i3 4th gen'))
assert.equal(gpu('AMD Radeon 570'), gpu('Radeon RX 570'))
assert.deepEqual(cpuScores('11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz').length, 1)

// --- Verdicts --------------------------------------------------------------

const verdict = (parts, overrides) => evaluateHardwareCompatibility(parts, profile(overrides))

assert.equal(verdict({
  minimum: [{ label: 'Processor', value: 'Something unheard of' }],
  recommended: [{ value: 'Requires a 64-bit processor and operating system' }]
}).status, 'unknown', 'a recommended block with only the 64-bit line vouches for nothing')

assert.equal(verdict({
  minimum: [{ label: 'Graphics', value: 'Voodoo 9000' }],
  recommended: [{ label: 'Memory', value: '16 GB RAM' }]
}).status, 'unknown', 'recommended memory alone cannot answer for an unknown minimum GPU')

assert.equal(verdict({ minimum: [{ label: 'Memory', value: '16 GB RAM' }] }, { memoryGb: 13.8 }).status, 'minimum', 'memory reserved by integrated graphics')
assert.equal(verdict({ minimum: [{ label: 'Memory', value: '16 GB RAM' }] }, { memoryGb: 11.7 }).status, 'below-minimum')
assert.equal(verdict({ minimum: [{ label: 'Memory', value: '1,024 MB RAM' }] }, { memoryGb: 0.5 }).minimum.checks[0].status, 'pass')

const fullDisk = verdict(requirements, { storageFreeGb: 10 })
assert.equal(fullDisk.status, 'recommended', 'free space is not a property of the hardware')
assert.deepEqual(fullDisk.lowStorage, { requiredGb: 31, freeGb: 10 })
assert.equal(fullDisk.minimum.checks.find((check) => check.component === 'storage').status, 'fail')
assert.equal(recommended.lowStorage, undefined)

const gpuRow = (value, graphics) => verdict({ minimum: [{ label: 'Graphics', value }] }, { graphics }).minimum.checks[0].status
assert.equal(gpuRow('NVIDIA GTX 970 4GB / AMD RX 480 8GB', [{ model: 'GeForce GTX 1060', vramGb: 6 }]), 'pass', 'the smaller alternative is enough')
assert.equal(gpuRow('DirectX 11 card with 2 GB VRAM', [{ model: 'Some Future Card', vramGb: 8 }]), 'pass')
assert.equal(gpuRow('RTX 9999 8GB', [{ model: 'Radeon RX 580', vramGb: 8 }]), 'unknown', 'memory does not stand in for an unknown model')
assert.equal(gpuRow('GTX 1060 6GB', [{ model: 'GeForce GTX 1060', vramGb: 3 }]), 'fail')

const cores = (value, physicalCores) => verdict({ minimum: [{ label: 'Processador', value }] }, { cpu: { brand: 'x', physicalCores } }).minimum.checks[0].status
assert.equal(cores('4 núcleos', 4), 'pass')
assert.equal(cores('Quad-core', 2), 'fail')
assert.equal(cores('8 cores', 6), 'unknown')

const clock = (value, speedGhz) => verdict({ minimum: [{ label: 'Processor', value }] }, { cpu: { brand: 'x', speedGhz } }).minimum.checks[0].status
assert.equal(clock('2 Ghz', 4.6), 'pass')
assert.equal(clock('5 GHz', 4.6), 'unknown')
assert.equal(clock('AMD Ryzen 3 2.6ghz+', 4.6), 'unknown', 'a family without a model is not just a clock')

const osRow = (value, osLabel) => verdict({ minimum: [{ label: 'OS', value }] }, { osLabel }).minimum.checks[0].status
assert.equal(osRow('Windows 7/8/10 (64-bit)', 'Microsoft Windows 10 Pro 10.0.19045'), 'pass')
assert.equal(osRow('Windows 11 or 10', 'Microsoft Windows 10 Pro 10.0.19045'), 'pass')
assert.equal(osRow('Windows 11', 'Microsoft Windows 10 Pro 10.0.19045'), 'fail')

assert.equal(classifyRequirement({ label: 'Процессор', value: '64-bit' }), 'other', 'a label in another alphabet is not a missing label')

// --- Detection -------------------------------------------------------------

assert.equal(cleanGpuName('AMD Radeon RX 6700 (radeonsi, navi22, LLVM 19.1.0, DRM 3.59)'), 'AMD Radeon RX 6700')
assert.equal(cleanGpuName('NVIDIA GeForce RTX 3060 Laptop GPU/PCIe/SSE2'), 'NVIDIA GeForce RTX 3060 Laptop GPU')

assert.deepEqual(parseVulkanGraphics([
  'GPU0:', '\tdriverVersion = 25.0.0', '\tdeviceType = PHYSICAL_DEVICE_TYPE_DISCRETE_GPU', '\tdeviceName = AMD Radeon RX 6700 (RADV NAVI22)',
  'GPU1:', '\tdeviceType = PHYSICAL_DEVICE_TYPE_CPU', '\tdeviceName = llvmpipe (LLVM 19)'
].join('\n')), [{ model: 'AMD Radeon RX 6700', driverVersion: '25.0.0' }])

const glx = '    Device: Mesa Intel(R) UHD Graphics 630 (CFL GT2) (0x3e9b)\n    Video memory: 15800MB\n'
assert.deepEqual(parseGlxGraphics(`${glx}    Unified memory: yes\n`), { model: 'Intel UHD Graphics 630' }, 'system memory is not VRAM')
assert.equal(parseGlxGraphics('OpenGL renderer string: llvmpipe (LLVM 19)'), null)

assert.equal(controllerVramGb({ vram: 256 }), undefined)
assert.equal(controllerVramGb({ vram: 4095 }), undefined)
assert.equal(controllerVramGb({ vram: 8192 }), 8)

assert.deepEqual(
  mergeAdapters([{ model: 'NVIDIA GeForce RTX 3070' }], [{ model: 'GeForce RTX 3070', vendor: 'NVIDIA', vramGb: 8 }, { model: 'UHD Graphics 630' }]),
  [{ model: 'NVIDIA GeForce RTX 3070', vendor: 'NVIDIA', vramGb: 8 }]
)

console.log('hardware compatibility tests passed')
