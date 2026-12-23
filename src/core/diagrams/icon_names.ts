/** The names of cloud services and technologies, made comparable: "Amazon Route 53", "Route53" and "route-53" are one name. */

import * as tech from '../tech'
import { ALIASES } from './icon_aliases'

/** Makers' names in front of a product, longest first. */
const VENDORS = [
  'amazon web services', 'microsoft azure', 'google cloud platform', 'google cloud', 'oracle cloud infrastructure', 'oracle cloud', 'huawei cloud', 'alibaba cloud',
  'amazon', 'aws', 'azure', 'microsoft', 'google', 'gcp', 'oracle', 'oci', 'huawei', 'alibaba', 'aliyun',
].map((name) => name.split(' '))

const STOP = new Set(['for', 'and', 'of', 'the', 'on', 'with'])
/** Words that name a kind of service, not a service. */
export const GENERIC: ReadonlySet<string> = new Set([
  'database', 'storage', 'service', 'gateway', 'server', 'network', 'cloud', 'compute', 'data', 'instance', 'app', 'apps',
])
/** Aliases too vague to name one product ("Azure SQL" is "SQL" without its vendor). */
const VAGUE = new Set(['sql', 'nosql', 'db'])

function singular(word: string): string {
  if (word.length <= 3) return word
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`
  if (word.endsWith('sses')) return word.slice(0, -2)
  return /[^sui]s$/.test(word) ? word.slice(0, -1) : word
}

/** Lower-case words: diacritics, punctuation and camel case split off. */
export const tokens = (name: string): string[] =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replaceAll('ı', 'i')
    .replace(/(\p{Ll})(?=\p{Lu})|(\p{Lu})(?=\p{Lu}\p{Ll})/gu, '$& ')
    .replaceAll('&', ' and ')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

function withoutVendor(words: string[]): string[] {
  const vendor = VENDORS.find((v) => words.length > v.length && v.every((w, i) => words[i] === w))
  return vendor ? withoutVendor(words.slice(vendor.length)) : words
}

export const keyTokens = (name: string): string[] =>
  withoutVendor(tokens(name))
    .filter((t) => !STOP.has(t))
    .map(singular)

/** Comparable key of a name ("Amazon Route 53" → "route53"). */
export const nameKey = (name: string): string => keyTokens(name).join('')

/** Per provider: the keys of every group of aliases a key is in. */
const aliasKeys = new Map<string, Map<string, string[]>>()

function aliasesOf(provider: string): Map<string, string[]> {
  let keys = aliasKeys.get(provider)
  if (!keys) {
    aliasKeys.set(provider, (keys = new Map()))
    for (const group of ALIASES[provider] ?? []) {
      const names = group.map(nameKey)
      for (const name of names) keys.set(name, [...(keys.get(name) ?? []), ...names])
    }
  }
  return keys
}

/** The key of a name, then those of its other names. */
export function expandKeys(provider: string, name: string): string[] {
  const key = nameKey(name)
  return key ? [...new Set([key, ...(aliasesOf(provider).get(key) ?? [])])] : []
}

/** The names a service may be written as, best first: as it is, and the parts of "Data lake (S3, Glue)" or "RDS for PostgreSQL". */
export function serviceCandidates(service: string): { exact: string[]; loose: string[] } {
  const exact = new Set<string>()
  const add = (name: string): void => {
    if (name.trim()) exact.add(name.trim())
  }
  add(service)
  const outside = service.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()
  add(outside)
  for (const [, inside] of service.matchAll(/\(([^)]*)\)/g)) inside!.split(/[,;]| \/ /).forEach(add)
  outside.split(/[,;+]| \/ | & | and /).forEach(add)
  const loose = [...exact].map((name) => name.split(/\s+(?:for|on|with)\s+/i)[0]!).filter((name) => name && !exact.has(name))
  return { exact: [...exact], loose: [...new Set(loose)] }
}

/** "Lambda function URL" → "Lambda function", "Lambda". */
export function* shorterNames(name: string): Generator<string> {
  const words = name.split(/\s+/)
  for (let n = words.length - 1; n > 0; n--) yield words.slice(0, n).join(' ')
}

let logos: Map<string, string> | null = null

/** Every technology's names as keys. */
function logoKeys(): Map<string, string> {
  if (logos) return logos
  const keys = new Map<string, string>()
  const add = (key: string, slug: string): void => {
    // "Oracle Database" without its vendor is just "database": not a name of its own
    if (key && !GENERIC.has(key) && !keys.has(key)) keys.set(key, slug)
  }
  for (const [slug, title] of tech.TECH) for (const name of [title, slug]) add(nameKey(name), slug)
  // a managed service also goes by its vendor's other names ("Cloud Spanner", "RDS")
  const providers = { amazon: 'aws', azure: 'azure', google: 'gcp' }
  for (const [slug, title] of tech.TECH) {
    const provider = Object.entries(providers).find(([vendor]) => slug.startsWith(vendor))?.[1]
    if (provider) for (const key of expandKeys(provider, title).slice(1)) if (!VAGUE.has(key)) add(key, slug)
  }
  return (logos = keys)
}

/** The bundled logo for a technology name ("torch" → pytorch, "sklearn" → scikitlearn). */
export function matchTech(name: string): string | null {
  const keys = logoKeys()
  const find = (written: string): string | null => expandKeys('tech', written).map((k) => keys.get(k)).find((slug) => slug !== undefined) ?? null
  const { exact, loose } = serviceCandidates(name)
  for (const c of [...exact, ...loose]) {
    const slug = find(c)
    if (slug) return slug
  }
  for (const c of exact) {
    for (const shorter of shorterNames(c)) {
      const slug = find(shorter)
      if (slug) return slug
    }
  }
  return null
}
