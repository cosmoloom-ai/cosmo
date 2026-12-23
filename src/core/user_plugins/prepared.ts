import fs from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { type CommandEntry, display, platformSupported, type PluginManifest, type PreviewLine, previewLines } from '../plugins/manifest'
import { appendLog, type Bounded, logHead, outcome, runBounded } from '../plugins/run'
import type { Skill } from '../skills/skill'
import type { Home, Installed } from '../user_plugins'
import { reason } from '../util/paths'
import { readChecked, removeDir } from './folder'
import type { Source } from './source'

/** Marks an installation that is being built, so that no clean-up takes it. */
export const INSTALLING = '.installing'

interface Checked {
  manifest: PluginManifest
  warnings: string[]
  /** Where its manifest is now: in a staging checkout, or the linked folder. */
  root: string
  /** The skills it brings. */
  skills: Skill[]
  source: Source
  /** The installed plugin with the same id, which it replaces. */
  replaces: Installed | null
  update_of: Installed | null
  /** Deleted by `install` and `cancel`. */
  staging: string | null
}

/** A checked plugin waiting for the user's yes. Call `install` or `cancel`. */
export class Prepared {
  readonly manifest: PluginManifest
  readonly warnings: string[]
  readonly root: string
  readonly skills: Skill[]
  readonly source: Source
  readonly replaces: Installed | null

  constructor(
    private readonly home: Home,
    private readonly checked: Checked,
  ) {
    ;({ manifest: this.manifest, warnings: this.warnings, root: this.root, skills: this.skills, source: this.source, replaces: this.replaces } = checked)
  }

  isUpdate = (): boolean => this.checked.update_of !== null
  isLink = (): boolean => this.source.kind === 'local'

  /** Everything it can run. */
  preview = (): PreviewLine[] => previewLines(this.manifest)

  /** The user said no. */
  async cancel(): Promise<void> {
    if (this.checked.staging) await removeDir(this.checked.staging)
  }

  /** The user said yes: install, update or link it. */
  async install(): Promise<Installed> {
    const { staging } = this.checked
    if (!staging) return this.register(this.root)
    try {
      const installed = await this.place(staging)
      await this.home.cleanup()
      return installed
    } finally {
      await removeDir(staging)
    }
  }

  private async register(root: string, managedPath: string | null = null): Promise<Installed> {
    const { id, name, version } = this.manifest
    await this.home.ensureUserDirs(id)
    return this.home.register({ id, name, version, enabled: true, root, source: { ...this.source, managed_path: managedPath } }, this.checked.update_of)
  }

  /** Move the checkout into a new installation folder, check that it still is what the user saw, build it and register it. */
  private async place(staging: string): Promise<Installed> {
    const parent = this.home.installationsDir(this.manifest.id)
    await fs.mkdir(parent, { recursive: true })
    const installation = await newFolder(parent, this.source.resolved_commit!.slice(0, 12))
    try {
      const marker = path.join(installation, INSTALLING)
      await fs.writeFile(marker, '')
      const checkout = path.join(installation, 'checkout')
      await fs.rename(path.join(staging, 'checkout'), checkout)
      const root = path.join(checkout, this.source.subdir ?? '')
      this.checkUnchanged(root, 'after')
      await this.build(root)
      // A build must not change what the user agreed to.
      this.checkUnchanged(root, 'in its build, after')
      const installed = await this.register(root, checkout)
      await fs.rm(marker)
      return installed
    } catch (e) {
      await removeDir(installation)
      throw e
    }
  }

  private checkUnchanged(root: string, when: string): void {
    if (!isDeepStrictEqual(readChecked(root).manifest, this.manifest)) throw new Error(`the plugin manifest changed ${when} the install preview; install stopped`)
  }

  /** Run the build steps for this system, in order. The first failure stops the install. */
  private async build(root: string): Promise<void> {
    const { build, platforms } = this.manifest
    for (const [i, step] of build.entries()) if (platformSupported(step.platforms, platforms)) await this.buildStep(step, `${i + 1}/${build.length}`, root)
  }

  private async buildStep({ command }: CommandEntry, step: string, root: string): Promise<void> {
    const { id } = this.manifest
    const log = (result: string) => appendLog(this.home.logFile(id), `${logHead(`build ${step}`, id, command)} → ${result}\n`)
    const failed = (detail: string) =>
      new Error(`error: plugin build failed\n  plugin: ${id}\n  build: ${step}\n  cwd: ${root}\n  command: ${display(command)}\n  ${detail}`)
    let result: Bounded
    try {
      result = await runBounded(command, root, withoutRuntimeVars(), BUILD_LIMIT_MS)
    } catch (e) {
      log(`error: ${reason(e)}`)
      throw failed(`error: failed to start: ${reason(e)}`)
    }
    log(outcome(result))
    if (result.code !== 0) throw failed(`status: ${result.status}${ending('stderr', result.stderr)}${ending('stdout', result.stdout)}`)
  }
}

const BUILD_LIMIT_MS = 10 * 60_000
/** Of a failed build's output, its error has the end. */
const SHOWN_CHARS = 64 << 10

function ending(label: string, output: string): string {
  const text = output.slice(-SHOWN_CHARS).trimEnd()
  return text && `\n\n${label}:\n${text}`
}

/** A build does not get what tells a plugin's commands where they run. */
function withoutRuntimeVars(): Record<string, null> {
  const names = ['COSMO_BIN_PATH', 'COSMO_ENV', 'COSMO_WORKSPACE', 'COSMO_WORKSPACE_ID', 'COSMO_PANE_ID', 'COSMO_RUN_ID']
  const plugin = Object.keys(process.env).filter((name) => name.startsWith('COSMO_PLUGIN_'))
  return Object.fromEntries([...names, ...plugin].map((name) => [name, null]))
}

/** A new folder `name` in `parent`, else `name-1`, `name-2`…: one that exists is never used again. */
async function newFolder(parent: string, name: string): Promise<string> {
  for (let n = 0; ; n++) {
    const folder = path.join(parent, n ? `${name}-${n}` : name)
    try {
      await fs.mkdir(folder)
      return folder
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
}
