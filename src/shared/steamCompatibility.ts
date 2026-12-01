export type SteamCompatibilityCategory = 'verified' | 'playable' | 'unsupported' | 'unknown'

export type SteamCompatibilityItem = {
  displayType?: number
  token: string
}

export type SteamCompatibilityRating = {
  category: SteamCompatibilityCategory
  categoryCode: number
  items: SteamCompatibilityItem[]
}

export type SteamCompatibility = {
  source: 'valve'
  deck?: SteamCompatibilityRating
  steamOs?: SteamCompatibilityRating
}
