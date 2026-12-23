/** What takes longer to know about a checkout than that it is there. */
export interface TreeFacts {
  /** Bytes on disk; null while they are counted. */
  size: number | null
  /** Ports that programs started in it listen on. */
  ports: number[]
  /** Unix seconds: when somebody or an agent was last there; 0: never. */
  used: number
}

/** By the path of the checkout. */
export type FactsOfTrees = Record<string, TreeFacts>

export interface SparsePreset {
  id: string
  name: string
  directories: string[]
}
/** Which folders a checkout has. */
export interface SparseState {
  /** null: all of them. */
  current: string[] | null
  presets: SparsePreset[]
}

export interface ReadName {
  /** `#12` or a pull request's address. */
  pull: number | null
  branch: string
  emoji: [code: string, emoji: string][]
}
