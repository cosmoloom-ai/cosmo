import fs from 'node:fs/promises'
import path from 'node:path'
import { configDir } from '../config/dir'
import { run, which } from '../process'
import { HEADERS, download, networkReason } from '../util/download'
import { fields, list, str, strs } from '../util/fields'
import { inside, reason } from '../util/paths'
import { slugOf } from './catalog'
import { idFor, keepAgent, ownAgent, ownAgents } from './own_agents'
import type { Env, OwnAgent, OwnKind } from './types'

/**
 * The agents that the protocol's own registry names, for the user to add with one press. Most are packages that `npx` or `uvx` fetch
 * when they start; others are downloads, which Cosmo takes only with a checksum and keeps in its own folder.
 */
/** `COSMO_AGENT_REGISTRY` names another one, for tests. */
const registry = (): string => process.env.COSMO_AGENT_REGISTRY || 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
const ASK_MS = 20_000
const UNPACK_MS = 5 * 60_000

/** What the registry calls the agents that Cosmo has by itself, some of them through a program in between. */
const BUILT_IN = new Set([
  'amp-acp', 'antigravity-acp', 'auggie', 'autohand', 'claude-acp', 'cline', 'codebuddy-code', 'codex-acp', 'cursor', 'devin', 'factory-droid', 'github-copilot-cli',
  'goose', 'grok-build', 'kilo', 'kimi', 'kimi-code', 'kiro', 'minimax-code', 'mistral-vibe', 'muse-code', 'opencode', 'opencode-v2', 'pi-acp', 'qoder', 'qwen-code'
])

interface Archive {
  url: string
  sha256: string
  /** The program in it. */
  program: string
}

export interface Offer {
  id: string
  name: string
  about: string
  version: string
  licence: string
  homepage: string
  /** What starts it: a package of `npx` or `uvx`, or a download. null: nothing for this system, or nothing that can be checked. */
  start: { command: string; args: string[]; env: Env; archive: Archive | null } | null
}

/** The registry as it is now, without what Cosmo has itself. */
export async function offers(): Promise<Offer[]> {
  try {
    const answer = await fetch(registry(), { headers: HEADERS, signal: AbortSignal.timeout(ASK_MS) })
    if (!answer.ok) throw new Error(`HTTP ${answer.status}`)
    return offersFrom(await answer.json())
  } catch (e) {
    throw new Error(`${new URL(registry()).host}: ${networkReason(e)}`, { cause: e })
  }
}

/** One that cannot be read is left out: the list is not Cosmo's. */
export function offersFrom(raw: unknown): Offer[] {
  const read = (one: unknown): Offer | null => {
    try {
      return offerFrom(one)
    } catch {
      return null
    }
  }
  return list(fields(raw).agents, read).filter((offer) => offer !== null && !BUILT_IN.has(offer.id)) as Offer[]
}

function offerFrom(raw: unknown): Offer {
  const f = fields(raw)
  const id = str(f.id)
  // It names a folder.
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`the id ${id}`)
  const page = [f.website, f.repository].map((url) => str(url, '')).find((url) => url.startsWith('https://')) ?? ''
  return { id, name: str(f.name), about: str(f.description, ''), version: str(f.version), licence: str(f.license, ''), homepage: page, start: startOf(fields(f.distribution)) }
}

const envFrom = (raw: unknown): Env => Object.entries(fields(raw)).map(([name, value]) => [name, str(value)])

function startOf(ways: Record<string, unknown>): Offer['start'] {
  const [npx, uvx, binary] = [fields(ways.npx), fields(ways.uvx), fields(fields(ways.binary)[system()])]
  if (npx.package) return { command: 'npx', args: ['-y', str(npx.package), ...strs(npx.args)], env: envFrom(npx.env), archive: null }
  if (uvx.package) return { command: 'uvx', args: [str(uvx.package), ...strs(uvx.args)], env: envFrom(uvx.env), archive: null }
  const [url, sha256] = [str(binary.archive, ''), str(binary.sha256, '')]
  if (!url.startsWith('https://') || !/^[0-9a-f]{64}$/i.test(sha256)) return null
  const program = str(binary.cmd).replaceAll('\\', '/').replace(/^\.\//, '')
  return { command: program, args: strs(binary.args), env: envFrom(binary.env), archive: { url, sha256, program } }
}

/** This computer as the registry names it. */
const system = (): string => `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`

/** The agent on the list that came from an offer. */
export const addedFrom = ({ id }: Offer): OwnAgent | undefined => ownAgents().find(({ offer }) => offer?.id === id)

/** Puts an offer on the list, or its new version in the place of the old. */
export async function addOffer(offer: Offer, signal: AbortSignal): Promise<OwnKind> {
  const { id, name, version, homepage, start } = offer
  if (!start) throw new Error(`the registry has no download of ${name} for this computer that can be checked`)
  const before = addedFrom(offer)
  const own: OwnKind = before?.id ?? idFor(id)
  const { command, args, env, archive } = start
  if (!archive && which(command) === null) throw new Error(`${name} starts with ${command}, which isn't installed`)
  const program = archive ? await fetched(archive, path.join(folderOf(own), folderFor(version)), signal) : command
  // That can take minutes. One that was taken off the list meanwhile stays off, and one that came with the same id stays as it is.
  if (Boolean(before) !== Boolean(ownAgent(own))) {
    if (archive) await removeDownloads(own)
    throw new Error(`the list of agents changed while ${name} was fetched; add it again`)
  }
  keepAgent({ id: own, name, command: program, args, env, homepage, offer: { id, version } } satisfies OwnAgent)
  if (archive) await removeOthers(own, [program, before?.command ?? program])
  return own
}

/** Where the downloads of an agent are. */
const folderOf = (id: OwnKind): string => path.join(configDir(), 'agents', slugOf(id))

/** The registry writes the version: with a letter first, and no dot at its end, it can name nothing but a folder in here. */
const folderFor = (version: string): string => `v${version.replace(/[^\w.-]/g, '_')}`.replace(/\.+$/, '')

export const removeDownloads = (id: OwnKind): Promise<void> => fs.rm(folderOf(id), { recursive: true, force: true, maxRetries: 3 })

/** Older versions go, but not the last one: a session may still run it. */
async function removeOthers(id: OwnKind, programs: string[]): Promise<void> {
  const versions = (await fs.readdir(folderOf(id))).map((name) => path.join(folderOf(id), name))
  const old = versions.filter((version) => !programs.some((program) => inside(program, version)))
  await Promise.all(old.map((version) => fs.rm(version, { recursive: true, force: true }).catch(() => {})))
}

/** Downloads and unpacks into `folder`; returns the program. What was there before goes only when all of it has worked. */
async function fetched({ url, sha256, program }: Archive, folder: string, signal: AbortSignal): Promise<string> {
  if (!inside(path.join(folder, program), folder)) throw new Error(`the program ${program} is not in its download`)
  await fs.mkdir(path.dirname(folder), { recursive: true })
  const work = await fs.mkdtemp(path.join(path.dirname(folder), 'new-'))
  const [part, files] = [path.join(work, 'part'), path.join(work, 'files')]
  const target = path.join(files, program)
  try {
    await fs.mkdir(files)
    await download({ url, sha256, size: null }, part, { signal, progress: () => {} })
    if (isArchive(url)) await unpack(part, files, url, signal)
    else {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.rename(part, target)
    }
    // Now that it is there it could be a link to somewhere else.
    if (!inside(target, files) || !(await fs.stat(target).catch(() => null))?.isFile()) throw new Error(`the download has no ${program}`)
    await fs.chmod(target, 0o755)
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 3 })
    await fs.rename(files, folder)
    return path.join(folder, program)
  } finally {
    await fs.rm(work, { recursive: true, force: true })
  }
}

const isZip = (url: string): boolean => /\.zip$/i.test(new URL(url).pathname)
const isArchive = (url: string): boolean => isZip(url) || /\.(tar(\.\w+)?|tgz|tbz2?|txz)$/i.test(new URL(url).pathname)

/** With the system's own tools; `tar` reads ZIP files too, except on Linux. */
async function unpack(archive: string, into: string, url: string, signal: AbortSignal): Promise<void> {
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  const [program, args] = isZip(url) && process.platform === 'linux' ? ['unzip', ['-q', archive, '-d', into]] as const : [tar, ['-xf', archive, '-C', into]] as const
  await run(program, [...args], { cwd: into, limit: UNPACK_MS, signal }).catch((e: unknown) => {
    throw new Error(`unpacking the download: ${reason(e)}`, { cause: e })
  })
}
