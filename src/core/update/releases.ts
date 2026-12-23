import type { KeyObject } from 'node:crypto'
import type { UpdatePrefs } from '../../shared/prefs'
import { HEADERS, networkReason, type WebFile } from '../util/download'
import { fields, list, num, optStr, str, type Fields } from '../util/fields'
import { reason } from '../util/paths'
import { compareVersions, parseVersion, VERSION } from '../version'
import { builtInKeys, Refused, SIGNATURE_FILE, verify } from './signature'

/** Where the releases are; `COSMO_RELEASES_URL` and `COSMO_RELEASES_API` name a server laid out the same way, for tests. */
const REPOSITORY = 'cosmoloom-ai/cosmo'
const fromEnv = (name: string, otherwise: string): string => (process.env[name]?.trim() || otherwise).replace(/\/+$/, '')
const releasesUrl = (): string => fromEnv('COSMO_RELEASES_URL', `https://github.com/${REPOSITORY}/releases`)
const apiUrl = (): string => fromEnv('COSMO_RELEASES_API', `https://api.github.com/repos/${REPOSITORY}`)

export const releasePage = (version: string): string => `${releasesUrl()}/tag/v${version.replace(/^v/, '')}`

/** One file of a release. */
export interface Download extends WebFile {
  /** `<windows|macos|linux>-<x86_64|aarch64>`. */
  platform: string
  /** `archive`: the bare app as a `.tar.gz`; `appimage`; installers people open themselves (`dmg`, `deb`). */
  kind: string
}

/** `latest.json`, which every release carries. */
export interface Manifest {
  version: string
  notes: string
  /** When the release came out (seconds since 1970), if it says so. */
  published: number | null
  downloads: Download[]
}

/** A newer version than this one. */
export interface Offer extends Manifest {
  /** The release's page. */
  page: string
}

export type Outcome =
  | { kind: 'up_to_date' }
  | { kind: 'available'; offer: Offer }
  /** Younger than the update delay: offered from `until` (seconds since 1970). */
  | { kind: 'held'; offer: Offer; until: number }

/** Changes when older apps cannot use a new manifest; they then say so. 2 listed the packages of the earlier app. */
const SCHEMA = 3

export function parseManifest(text: string): Manifest {
  try {
    return readManifest(fields(JSON.parse(text.replace(/^\uFEFF/, ''))))
  } catch (e) {
    throw new Error(`latest.json: ${reason(e)}`, { cause: e })
  }
}

function readManifest(o: Fields): Manifest {
  if (o.schema !== SCHEMA) throw new Error(`manifest schema ${String(o.schema)} (this Cosmo reads ${SCHEMA})`)
  const version = str(o.version)
  if (!parseVersion(version)) throw new Error(`"${version}" is not a version`)
  const downloads = list(o.downloads, (raw) => {
    const d = fields(raw)
    return { platform: str(d.platform), kind: str(d.kind), url: str(d.url), sha256: str(d.sha256), size: num(d.size) }
  })
  return { version, notes: str(o.notes, ''), published: seconds(o.published), downloads }
}

function seconds(time: unknown): number | null {
  const ms = Date.parse(optStr(time) ?? '')
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000)
}

export const newer = (a: string, b: string): boolean => compareVersions(a, b) > 0

/** The newest release of the channel, when it is newer than this version, signed, and as old as the user wants it (`now` in seconds). */
export async function check(prefs: UpdatePrefs, now: number, keys: readonly KeyObject[] = builtInKeys()): Promise<Outcome> {
  const release = prefs.channel === 'preview' ? await newestRelease() : latestRelease()
  if (!release) return { kind: 'up_to_date' }
  const bytes = await read(release.manifest)
  const manifest = parseManifest(bytes.toString('utf8'))
  if (!newer(manifest.version, VERSION)) return { kind: 'up_to_date' }
  if (keys.length > 0) await checkSignature(keys, manifest.version, bytes, release.signature)
  const offer: Offer = { ...manifest, notes: manifest.notes.trim() || release.notes, published: manifest.published ?? release.published, page: releasePage(manifest.version) }
  return delayed(offer, prefs, now)
}

interface Release {
  /** Where its `latest.json` is, and the signature of that. */
  manifest: string
  signature: string | null
  notes: string
  published: number | null
}

/** GitHub sends `latest` to the newest release that is no prerelease. */
function latestRelease(): Release {
  const folder = `${releasesUrl()}/latest/download`
  return { manifest: `${folder}/latest.json`, signature: `${folder}/${SIGNATURE_FILE}`, notes: '', published: null }
}

/** The newest release with a manifest, prerelease or not. */
async function newestRelease(): Promise<Release | null> {
  const releases = list(JSON.parse((await read(`${apiUrl()}/releases?per_page=30`)).toString('utf8')), fields).flatMap((r) => {
    const files = new Map(list(r.assets, fields).map((file) => [file.name, optStr(file.browser_download_url)]))
    const manifest = files.get('latest.json')
    if (r.draft === true || !manifest) return []
    return [{ tag: str(r.tag_name), manifest, signature: files.get(SIGNATURE_FILE) ?? null, notes: optStr(r.body) ?? '', published: seconds(r.published_at) }]
  })
  return releases.sort((a, b) => compareVersions(b.tag, a.tag))[0] ?? null
}

async function checkSignature(keys: readonly KeyObject[], version: string, manifest: Buffer, url: string | null): Promise<void> {
  const signature = url && (await readIfThere(url))
  try {
    if (!signature) throw new Error(`its release has no signature (${SIGNATURE_FILE})`)
    verify(keys, manifest, signature.toString('utf8'))
  } catch (e) {
    throw new Refused(`the update to Cosmo ${version} was refused: ${reason(e)}`)
  }
}

const MAX_DELAY_DAYS = 90

/** A release without a date is held for the whole delay: it exists to let others try a release first. */
function delayed(offer: Offer, { delay_days, skip_delay_for }: UpdatePrefs, now: number): Outcome {
  const delay = Math.min(Math.max(delay_days, 0), MAX_DELAY_DAYS) * 86_400
  const until = (offer.published ?? now) + delay
  return delay === 0 || skip_delay_for === offer.version || until <= now ? { kind: 'available', offer } : { kind: 'held', offer, until }
}

const LIMIT_MS = 30_000
const MAX_BYTES = 8 * 1024 * 1024

async function read(url: string): Promise<Buffer> {
  const found = await readIfThere(url)
  if (!found) throw new Error(`${url}: HTTP 404`)
  return found
}

/** A small file of the release server; null when it has none. */
async function readIfThere(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { headers: { ...HEADERS, accept: 'application/json, */*' }, signal: AbortSignal.timeout(LIMIT_MS) })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of res.body ?? []) {
      size += chunk.length
      if (size > MAX_BYTES) throw new Error(`larger than ${MAX_BYTES / 1024 / 1024} MB`)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  } catch (e) {
    throw new Error(`${url}: ${networkReason(e)}`, { cause: e })
  }
}
