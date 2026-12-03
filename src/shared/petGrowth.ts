export interface PetGrowth {
  level: number
  experience: number
  experiencePerLevel: number
}

export type PetGrowthState =
  | { status: 'signed-out' | 'connecting'; progress: null }
  | { status: 'online'; progress: PetGrowth }
  | { status: 'disconnected'; progress: PetGrowth | null }
