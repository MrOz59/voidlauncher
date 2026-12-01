export type RequirementRow = { label?: string; value: string }

export type GameRequirements = {
  minimum?: RequirementRow[]
  recommended?: RequirementRow[]
}

export type HardwareComponent =
  | 'architecture'
  | 'os'
  | 'cpu'
  | 'memory'
  | 'gpu'
  | 'storage'
  | 'directx'
  | 'other'

export type RequirementCheckStatus = 'pass' | 'fail' | 'unknown'
export type HardwareCompatibilityStatus = 'recommended' | 'minimum' | 'below-minimum' | 'unknown'

export type GraphicsAdapter = {
  vendor?: string
  model: string
  vramGb?: number
  driverVersion?: string
}

export type HardwareProfile = {
  platform: string
  architecture: string
  osLabel: string
  cpu: {
    manufacturer?: string
    brand: string
    logicalCores?: number
    physicalCores?: number
    speedGhz?: number
  }
  memoryGb: number
  graphics: GraphicsAdapter[]
  storageFreeGb?: number
}

export type RequirementCheck = {
  index: number
  component: HardwareComponent
  status: RequirementCheckStatus
  required: string
  detected?: string
}

export type RequirementTierEvaluation = {
  status: RequirementCheckStatus
  checks: RequirementCheck[]
  passCount: number
  failCount: number
  unknownCount: number
}

export type HardwareCompatibilityResult = {
  status: HardwareCompatibilityStatus
  profile: HardwareProfile
  minimum?: RequirementTierEvaluation
  recommended?: RequirementTierEvaluation
  /** Set when the game does not fit. Kept apart from `status`, which is about the hardware. */
  lowStorage?: { requiredGb: number; freeGb: number }
}
