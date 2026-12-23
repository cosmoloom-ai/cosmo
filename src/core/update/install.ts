import path from 'node:path'
import { fs, isFile } from './files'
import type { Download, Manifest } from './releases'

/** A copy of Cosmo that can replace itself. */
export interface Installed {
  /** `archive`: a folder of its own (the Windows setup's, or an unpacked archive) or `Cosmo.app`; `appimage`: that one file. Also the kind of download it takes. */
  kind: 'archive' | 'appimage'
  /** The folder, bundle or file that is replaced. */
  root: string
  /** What starts the app. */
  program: string
}

/**
 * `manual`: a system package, a place this user cannot write to (macOS also runs an app from a disk image, or one just
 * downloaded from a read-only place), or a build that is not packaged. There the user is only told of a new version.
 */
export type Install = Installed | { kind: 'manual' }

/** What tells how a program is installed. */
export interface Surroundings {
  program: string
  platform: NodeJS.Platform
  appimage?: string
  appdir?: string
}

const here = (): Surroundings => ({
  program: fs.realpathSync.native(process.execPath),
  platform: process.platform,
  appimage: process.env.APPIMAGE,
  appdir: process.env.APPDIR
})

export function detectInstall({ program, platform, appimage, appdir }: Surroundings = here()): Install {
  const dir = path.dirname(program)
  const root = platform === 'darwin' ? path.resolve(dir, '../..') : dir
  const found = { kind: 'archive', root, program } as const
  if (!needed(found).every((file) => isFile(path.join(root, file)))) return { kind: 'manual' }
  if (platform === 'linux') {
    const file = appImageOf(program, appimage, appdir)
    if (file) return writable({ kind: 'appimage', root: file, program: file })
    // Where system packages put it.
    if (/^\/(usr|opt)\//.test(dir)) return { kind: 'manual' }
  }
  return writable(found)
}

/**
 * The AppImage this program runs from. Whatever an AppImage starts inherits its variables, and anyone can set them: they
 * count only for a program inside the mounted image.
 */
function appImageOf(program: string, appimage = '', appdir = ''): string | null {
  if (!path.isAbsolute(appdir) || !path.isAbsolute(appimage) || !isFile(appimage) || !fs.existsSync(appdir)) return null
  return program.startsWith(fs.realpathSync.native(appdir) + path.sep) ? appimage : null
}

/** An update is put beside what it replaces, and takes its name. */
function writable(install: Installed): Install {
  const probe = `${install.root}.probe-${process.pid}`
  try {
    fs.accessSync(install.root, fs.constants.W_OK)
    fs.closeSync(fs.openSync(probe, 'w'))
    fs.rmSync(probe)
    return install
  } catch {
    return { kind: 'manual' }
  }
}

/** A macOS app: a folder with a signature. */
export const isBundle = (root: string): boolean => root.endsWith('.app')

/** The files without which a copy would not start, from its root. */
function needed({ root, program }: Installed): string[] {
  return [path.relative(root, program), ...(isBundle(root) ? ['Contents/Info.plist', 'Contents/Resources/app.asar'] : ['resources/app.asar'])]
}

/** The first file missing in a copy that is to replace the install; null: it is whole. */
export function missingIn(copy: string, install: Installed): string | null {
  if (install.kind === 'appimage') return isFile(copy) ? null : path.basename(copy)
  return needed(install).find((file) => !isFile(path.join(copy, file))) ?? null
}

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macos', win32: 'windows' }
const PROCESSORS: Partial<Record<NodeJS.Architecture, string>> = { arm64: 'aarch64', x64: 'x86_64' }

/** This computer in the manifest's words. */
export const platformKey = (): string => `${SYSTEMS[process.platform] ?? process.platform}-${PROCESSORS[process.arch] ?? process.arch}`

/** What the install is updated from; null: nothing it can apply. */
export const choose = ({ downloads }: Manifest, install: Install): Download | null =>
  downloads.find((d) => d.platform === platformKey() && d.kind === install.kind) ?? null
