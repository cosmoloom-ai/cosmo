/** What the paths inside a vendor's icon pack say: which icon it is, which of its variants, and whose pack. */

import { Limits, PROVIDERS, type IconEntry, type IconKind, type Provider } from './types'

const slashes = (name: string): string => name.replaceAll('\\', '/')
const segments = (name: string): string[] => slashes(name).split('/').filter(Boolean)

/** Is this no plain path inside the pack? Names of a pack are never used as paths, but one that tries to leave it is not trusted. */
export function isUnsafe(name: string): boolean {
  if (!name || name.length > Limits.NAME_LENGTH || name.includes('\0')) return true
  if (/^(\/|[a-z]:)/i.test(slashes(name))) return true
  const parts = segments(name)
  return parts.length > Limits.DEPTH || parts.some((p) => p === '..' || p === '.')
}

/** Files of the archiver and the file manager. */
export const isJunk = (name: string): boolean => segments(name).some((p) => p === '__MACOSX' || /^\.[^.]/.test(p))

/** What the vendors put around a name: prefixes, sizes, colours, themes. */
const DECORATION = [
  /^(Arch-Category|Arch|Res)_/i,
  /^\d+-icon-service-/i,
  /@\d+x$/i,
  /[-_](light|dark)$/i,
  /-\d{2,4}-color(-rgb)?$/i,
  /[-_](rgb|colou?r)$/i,
  /[-_]\d{2,3}(px)?$/i,
  /[-_](light|dark)$/i,
]

/** "Arch_Amazon-EC2_64" → "Amazon EC2" */
export const nameFromStem = (stem: string): string =>
  DECORATION.reduce((s, pattern) => s.replace(pattern, ''), stem)
    .replace(/[-_\s]+/g, ' ')
    .trim()

export type Described = Pick<IconEntry, 'name' | 'stem' | 'kind' | 'category' | 'format'> & { alt: string[] }

function kindOf(stem: string, folders: readonly string[]): IconKind {
  const inFolder = (start: string): boolean => folders.some((f) => f.toLowerCase().startsWith(start))
  if (/^arch-category_/i.test(stem) || inFolder('category-icons')) return 'category'
  if (inFolder('architecture-group-icons')) return 'group'
  if (/^res_/i.test(stem) || inFolder('resource-icons')) return 'resource'
  return 'service'
}

function categoryOf(folders: readonly string[]): string | undefined {
  const aws = folders.find((f) => /^(Arch|Res)_/.test(f))
  if (aws) return aws.replace(/^(Arch|Res)_/, '').replace(/[-_]/g, ' ')
  const icons = folders.findLastIndex((f) => f.toLowerCase() === 'icons')
  return icons < 0 ? undefined : folders[icons + 1]
}

/** The icon a file of a pack is; null for files that are none. */
export function describePath(path: string): Described | null {
  const folders = segments(path)
  const [, stem, extension] = /^(.+)\.(svg|png)$/i.exec(folders.pop() ?? '') ?? []
  if (!stem || !extension) return null
  const name = nameFromStem(stem)
  if (!name) return null
  const alt: string[] = []
  const last = folders.at(-1)
  // `Cloud Run/SVG/icon.svg`; `cloud-run/Cloud_Run.svg`
  if (last && folders.length > 1 && /^(svg|png)$/i.test(last)) alt.push(folders.at(-2)!)
  else if (last && !/^\d+$/.test(last) && nameFromStem(last).toLowerCase() === name.toLowerCase()) alt.push(last)
  const format = extension.toLowerCase() as 'svg' | 'png'
  return { stem, name, kind: kindOf(stem, folders), category: categoryOf(folders), alt: alt.filter((a) => a !== name), format }
}

const SIZES: Record<string, number> = { 64: 30, 48: 28, 32: 20, 16: 5 }

/** How good a variant of an icon is for drawings: SVG, 64 or 48 px, light. */
export function variantScore(path: string): number {
  const file = segments(path).at(-1) ?? ''
  const px = /[-_](\d{2,3})(?:@\d+x)?(?:[-_](?:light|dark))?\.(?:svg|png)$/i.exec(file)?.[1] ?? /\/(\d{2,3})\/[^/]*$/.exec(slashes(path))?.[1]
  const vector = /\.svg$/i.test(file) ? 100 : 0
  return vector + (SIZES[px ?? ''] ?? 10) - (/@\d+x\.\w+$/i.test(file) ? 50 : 0) - (/[-_]dark\.\w+$/i.test(file) ? 20 : 0)
}

const GCP_SERVICES =
  'bigquery|cloud ?run|compute ?engine|gke|kubernetes engine|cloud storage|pub ?sub|cloud ?sql|vertex|spanner|looker|apigee|anthos|alloydb|dataflow|dataproc|firestore'

/** Signs of a vendor in a path (lower case, `/`), and how much each counts. */
const SIGNS: readonly [Provider, RegExp, number][] = [
  ['aws', /(^|\/)(architecture-service-icons|architecture-group-icons|resource-icons|category-icons)_|(^|\/)(arch|res)_(amazon|aws)[-_]/, 3],
  ['aws', /(^|\/)(arch|res)_(?!(amazon|aws)[-_])/, 1],
  ['azure', /azure_public_service_icons|(^|\/)\d+-icon-service-/, 3],
  ['gcp', /google[-_ ]?cloud|(^|[^a-z0-9])gcp([^a-z0-9]|$)/, 2],
  ['gcp', new RegExp(`(^|/)(${GCP_SERVICES.replaceAll(' ', '[-_ ]')})(/|\\.)`), 1],
  ['oci', /(^|[^a-z0-9])oci([^a-z0-9]|$)|oracle/, 2],
  ['huawei', /huawei/, 3],
  ['alibaba', /alibaba|aliyun/, 3],
]

/** Whose pack it is, from its paths and its own name; null when that is not clear. */
export function detectProvider(paths: readonly string[], packName: string): Provider | null {
  const score = new Map<Provider, number>(PROVIDERS.map((p) => [p, 0]))
  for (const raw of [packName, ...paths.slice(0, 20_000)]) {
    const path = slashes(raw).toLowerCase()
    for (const [provider, sign, points] of SIGNS) if (sign.test(path)) score.set(provider, score.get(provider)! + points)
  }
  const [[first, most], [, second]] = [...score].sort((a, b) => b[1] - a[1]) as [[Provider, number], [Provider, number]]
  return most < 3 || second * 2 > most ? null : first
}

/** "Icon-package_07312026.zip" with the hash of its content → "icon-package-07312026-1a2b3c4d" */
export function packIdOf(name: string, hash: number): string {
  const base = name
    .replace(/\.zip$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-|-$/g, '')
  return `${base || 'pack'}-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export const isPackId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/.test(id)
