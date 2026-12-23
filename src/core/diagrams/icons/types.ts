/** Cloud vendors whose icon packs can be imported. */
export const PROVIDERS = ['aws', 'azure', 'gcp', 'oci', 'huawei', 'alibaba'] as const
export type Provider = (typeof PROVIDERS)[number]

export const isProvider = (name: unknown): name is Provider => PROVIDERS.includes(name as Provider)

/** A pack comes from the internet: what it may cost to read. */
export const Limits = {
  ZIP_BYTES: 256 * 1024 * 1024,
  ENTRIES: 40_000,
  ICON_BYTES: 2 * 1024 * 1024,
  ICONS: 12_000,
  TOTAL_BYTES: 200 * 1024 * 1024,
  DEPTH: 12,
  NAME_LENGTH: 512,
} as const

export type IconErrorCode = 'not_zip' | 'too_big' | 'too_many_entries' | 'no_icons' | 'provider_unknown' | 'io'

const MESSAGES: Record<IconErrorCode, (detail: string) => string> = {
  not_zip: (d) => `not a readable ZIP (${d})`,
  too_big: (d) => `too large (${d})`,
  too_many_entries: (d) => `too many entries (${d})`,
  no_icons: () => 'no SVG or PNG icons found',
  provider_unknown: () => 'the provider could not be recognised',
  io: (d) => d,
}

/** Why a pack could not be imported; with `provider_unknown` the caller asks the user which one it is. */
export class IconError extends Error {
  constructor(
    readonly code: IconErrorCode,
    detail = '',
  ) {
    super(MESSAGES[code](detail))
  }
}

/** What an icon stands for, best match first. */
export const ICON_KINDS = ['service', 'resource', 'group', 'category'] as const
export type IconKind = (typeof ICON_KINDS)[number]

export interface IconEntry {
  /** "Amazon EC2" */
  name: string
  /** Its file name in the vendor's pack, without the extension. */
  stem: string
  alt?: string[]
  kind: IconKind
  category?: string
  /** `icons/000001.svg`, in the folder of the pack. */
  file: string
  format: 'svg' | 'png'
  w?: number
  h?: number
}

/** `index.json` of an imported pack. */
export interface PackIndex {
  version: number
  provider: Provider
  packId: string
  name: string
  source: string
  importedAt: string
  bytes: number
  icons: IconEntry[]
}

export interface Pack {
  index: PackIndex
  dir: string
}
