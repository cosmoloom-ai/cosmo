import path from 'node:path'
import * as process_ from '../process'
import { readJson, writeJson } from '../store'
import { download, type Progress } from '../util/download'
import { fields, str } from '../util/fields'
import { reason } from '../util/paths'
import { VERSION } from '../version'
import { fs, move, remove, updateFile, updatesDir } from './files'
import { choose, isBundle, missingIn, type Installed } from './install'
import { newer, type Offer } from './releases'

/** A downloaded, checked version that waits beside the install to take its place. */
export interface Ready {
  version: string
  /** What it replaces. */
  install: string
  staged: string
}

/** What an update leaves beside the install: a download, a copy being unpacked, the staged one, and the version it replaced. */
const [PART, UNPACKED, STAGED, REPLACED] = ['.part', '.download', '.new', '.old']

const readyFile = (): string => updateFile('ready.json')

/** The staged version, while it is whole, newer than this one and meant for this install. */
export function ready(install: Installed): Ready | null {
  const found = readJson(readyFile(), (raw) => {
    const o = fields(raw)
    return { version: str(o.version, ''), install: str(o.install, ''), staged: str(o.staged, '') }
  })
  return found.install === install.root && newer(found.version, VERSION) && missingIn(found.staged, install) === null ? found : null
}

export const forgetReady = (): Promise<void> => remove(readyFile())

/** Remove what earlier updates left; the staged version stays while it still waits. */
export async function cleanUp(install: Installed): Promise<void> {
  const waiting = ready(install) !== null
  if (!waiting) await remove(updatesDir())
  await Promise.all([PART, UNPACKED, REPLACED, ...(waiting ? [] : [STAGED])].map((suffix) => remove(install.root + suffix)))
}

/** Download the offered version, check it and put it beside the install. Null: the release has nothing for this install. */
export async function stage(offer: Offer, install: Installed, watch: Progress): Promise<Ready | null> {
  const wanted = choose(offer, install)
  if (!wanted) return null
  const { root } = install
  const part = root + PART
  const staged = root + STAGED
  try {
    fs.mkdirSync(updatesDir(), { recursive: true })
    await download(wanted, part, watch)
    const copy = install.kind === 'appimage' ? part : await unpack(part, root + UNPACKED, watch.signal)
    if (install.kind === 'appimage') fs.chmodSync(part, 0o755)
    await checkCopy(copy, install, watch.signal)
    watch.signal.throwIfAborted()
    // Its record is written when the copy is there, and an older one goes first: it always says what is staged.
    await forgetReady()
    await remove(staged)
    await move(copy, staged, 3000)
  } finally {
    await remove(part)
    await remove(root + UNPACKED)
  }
  const found: Ready = { version: offer.version, install: root, staged }
  writeJson(readyFile(), found)
  return found
}

const UNPACK_MS = 10 * 60_000

/** Unpack a `.tar.gz` that holds one folder; that folder. The system's own `tar` keeps links and permissions, and another process does the work. */
async function unpack(archive: string, into: string, signal: AbortSignal): Promise<string> {
  await remove(into)
  fs.mkdirSync(into)
  await process_.run(tar(), ['-xzf', archive, '-C', into], { cwd: path.dirname(into), limit: UNPACK_MS, signal }).catch((e: unknown) => {
    throw new Error(`unpacking the update: ${reason(e)}`, { cause: e })
  })
  const [folder, ...more] = fs.readdirSync(into)
  if (!folder || more.length > 0) throw new Error('the download is not one folder')
  return path.join(into, folder)
}

/** By its full path on Windows, where another `tar` (Git's) may come first and reads `C:` as a computer's name. */
const tar = (): string => (process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar')

async function checkCopy(copy: string, install: Installed, signal: AbortSignal): Promise<void> {
  const missing = missingIn(copy, install)
  if (missing) throw new Error(`the download has no ${missing}`)
  if (isBundle(install.root)) await checkSeal(copy, install.root, signal)
  if (process.platform === 'win32') keepUninstaller(install.root, copy)
}

/** The setup's uninstaller is no part of the archive. */
function keepUninstaller(root: string, copy: string): void {
  for (const name of fs.readdirSync(root)) if (/^uninstall .*\.exe$/i.test(name)) fs.copyFileSync(path.join(root, name), path.join(copy, name))
}

const CODESIGN = '/usr/bin/codesign'
const CODESIGN_MS = 120_000

/**
 * The new `Cosmo.app` is intact, or it would not open and leave no Cosmo to repair it with. When a developer team signed the
 * installed one, the same team must have signed the new one; a build from source has none.
 */
async function checkSeal(app: string, installed: string, signal: AbortSignal): Promise<void> {
  // `codesign` reports on standard error.
  const options = { cwd: '/', limit: CODESIGN_MS, signal }
  const { stderr } = await process_.capture(CODESIGN, ['-dv', installed], options)
  const team = teamOf(stderr)
  const byTeam = team === null ? [] : ['-R', `=anchor apple generic and certificate leaf[subject.OU] = "${team}"`]
  await process_.run(CODESIGN, ['--verify', '--deep', '--strict', ...byTeam, app], options).catch((e: unknown) => {
    const what = team === null ? 'is not intact' : `is not intact or not signed by this app's developer (${team})`
    throw new Error(`the downloaded Cosmo.app ${what}: ${reason(e)}`, { cause: e })
  })
}

/** The team in what `codesign -dv` says; null for an app that is not signed, or by nobody ("not set"). */
export const teamOf = (said: string): string | null => /^TeamIdentifier=([A-Z0-9]+)$/m.exec(said)?.[1] ?? null
