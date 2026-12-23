import type { KeyObject } from 'node:crypto'
import type { UpdatePrefs } from '../../shared/prefs'
import { now } from '../model'
import { logWarn } from '../store'
import { limiter } from '../util/async'
import { Emitter } from '../util/emitter'
import { reason } from '../util/paths'
import { VERSION } from '../version'
import { apply, open, takeApplied } from './apply'
import { choose, detectInstall, type Install } from './install'
import { saveNotes } from './notes'
import { check, releasePage, type Offer, type Outcome } from './releases'
import { builtInKeys, Refused } from './signature'
import { cleanUp, forgetReady, ready, stage, type Ready } from './stage'

/** Where an update stands. */
export type Phase =
  /** `unavailable`: this build does not update itself. `manual`: a new version that the user installs. `ready`: it goes in at a restart. */
  | { kind: 'unavailable' | 'idle' | 'checking' | 'up_to_date' | 'available' | 'manual' | 'ready' }
  | { kind: 'downloading'; part: number }
  /** Kept back by the update delay until then (seconds since 1970). */
  | { kind: 'held'; until: number }
  | { kind: 'failed'; error: string }

/** An update that did not go in; `error` is empty when nobody could say why. */
export interface NotApplied {
  version: string
  error: string
}

/** What the user is told at the moment it happens. */
export type Notice =
  | { kind: 'up_to_date' }
  | { kind: 'available' | 'ready'; version: string }
  | { kind: 'check_failed' | 'download_failed'; error: string }
  | ({ kind: 'apply_failed' } & NotApplied)

export interface UpdaterHost {
  prefs(): UpdatePrefs
  /** Save that this version is offered despite the delay. */
  skipDelay(version: string): void
}

/** The network of a computer that has just started or woken is often not there yet. */
const FIRST_CHECK_SECS = 10
const CHECK_EVERY_SECS = 60 * 60
const LONGEST_RETRY_SECS = 30 * 60

/** Seconds to the next check in the background after so many failed ones in a row: 1, 2, 4… at most 30 minutes. */
export const nextCheckIn = (failed: number): number => (failed === 0 ? CHECK_EVERY_SECS : Math.min(60 * 2 ** (failed - 1), LONGEST_RETRY_SECS))

/** Whether this build looks for updates: a packaged one does, and one that is given a server. `COSMO_NO_UPDATE` turns it off. */
function enabled(install: Install): boolean {
  const off = process.env.COSMO_NO_UPDATE?.toLowerCase() ?? ''
  if (!['', '0', 'false'].includes(off)) return false
  return install.kind !== 'manual' || import.meta.url.includes('app.asar') || !!process.env.COSMO_RELEASES_URL
}

/**
 * The app's own updates. In the background it looks for a new version and says so, or in `auto` downloads it; that goes in
 * when the app quits after "Restart to update", or in `auto` at any quit.
 */
export class Updater extends Emitter<{ change: void; notice: Notice }> {
  phase: Phase = { kind: 'idle' }
  /** The newer version that was found last. */
  offer: Offer | null = null
  /** The staged one. */
  ready: Ready | null = null
  not_applied: NotApplied | null = null
  private failed = 0
  private timer: NodeJS.Timeout | null = null
  private checking: Promise<void> | null = null
  /** The user waits for the check that goes on. */
  private asked = false
  private downloading: AbortController | null = null
  /** The settings changed while it was busy. */
  private outdated = false
  private reopen = false
  private quitting = false
  /** The version the user was told of: once is enough. */
  private told: string | null = null
  /** The files beside the install change in one place at a time: the clean-up, a download, the update going in. */
  private readonly beside = limiter(1)

  constructor(
    private readonly host: UpdaterHost,
    private readonly install: Install = detectInstall(),
    private readonly keys: () => KeyObject[] = builtInKeys
  ) {
    super()
    if (!enabled(install)) this.phase = { kind: 'unavailable' }
  }

  /** See what became of the last update, tidy up, and begin to look for new ones. */
  async start(): Promise<void> {
    const { install } = this
    if (this.phase.kind === 'unavailable') return
    const applied = await takeApplied()
    if (applied) {
      logWarn(`update to ${applied.version} did not go in (${VERSION} still runs): ${applied.error}`)
      this.not_applied = applied
      this.emit('notice', { kind: 'apply_failed', ...applied })
    }
    if (install.kind !== 'manual') {
      this.ready = ready(install)
      void this.beside(() => cleanUp(install)).catch((e: unknown) => logWarn(`update clean-up: ${reason(e)}`))
    }
    this.show({ kind: 'idle' })
    this.arm(FIRST_CHECK_SECS)
  }

  /** The user changed the update settings. */
  prefsChanged(): void {
    if (this.phase.kind === 'unavailable') return
    this.outdated = true
    if (this.checking || this.downloading) return
    this.offer = null
    this.show({ kind: 'idle' })
    this.arm()
  }

  /** Look for a new version. One the user asks for (`asked`) always answers, and never downloads by itself. */
  async check(asked: boolean): Promise<void> {
    if (this.busy()) return
    this.asked ||= asked
    if (asked) this.show({ kind: 'checking' })
    // Not at once: `look` ends by clearing `checking`.
    await (this.checking ??= Promise.resolve().then(() => this.look()))
  }

  private async look(): Promise<void> {
    try {
      let found: Outcome
      // Again when the settings changed meanwhile: the answer may be of the other channel.
      do {
        this.outdated = false
        found = await check(this.host.prefs(), now(), this.keys())
      } while (this.outdated)
      this.failed = 0
      const asked = this.answered()
      this.offer = found.kind === 'up_to_date' ? null : found.offer
      if (found.kind === 'available') this.found(found.offer, asked)
      else this.show(found.kind === 'held' ? { kind: 'held', until: found.until } : { kind: 'up_to_date' })
      if (found.kind === 'up_to_date' && asked) this.emit('notice', { kind: 'up_to_date' })
    } catch (e) {
      this.failed++
      const asked = this.answered()
      const error = reason(e)
      logWarn(`update check: ${error}`)
      // A refused version is no passing trouble with the network.
      if (asked || e instanceof Refused) this.show(this.ready ? { kind: 'ready' } : { kind: 'failed', error })
      if (asked) this.emit('notice', { kind: 'check_failed', error })
    }
    this.arm()
  }

  /** The check is over: did the user ask for it? */
  private answered(): boolean {
    const { asked } = this
    this.checking = null
    this.asked = false
    return asked
  }

  private found(offer: Offer, asked: boolean): void {
    const { version } = offer
    const applies = choose(offer, this.install) !== null
    this.show({ kind: applies ? 'available' : 'manual' })
    if (this.ready?.version === version) {
      if (asked) this.emit('notice', { kind: 'ready', version })
      return
    }
    if (applies && !asked && this.host.prefs().mode === 'auto') return void this.download(false)
    if (asked || this.told !== version) this.emit('notice', { kind: 'available', version })
    this.told = version
  }

  /** Download the offered version and stage it. */
  async download(asked = true): Promise<void> {
    const { offer, install } = this
    if (!offer || install.kind === 'manual' || this.checking || this.busy()) return
    const stop = new AbortController()
    this.downloading = stop
    this.phase = { kind: 'downloading', part: 0 }
    this.emit('change')
    try {
      const staged = await this.beside(() => stage(offer, install, { signal: stop.signal, progress: (part) => this.progress(part) }))
      this.downloading = null
      if (staged) {
        saveNotes(offer)
        this.ready = staged
        this.not_applied = null
        this.emit('notice', { kind: 'ready', version: staged.version })
      }
      this.show({ kind: staged ? 'ready' : 'manual' })
    } catch (e) {
      this.downloading = null
      if (this.quitting) return
      const error = reason(e)
      logWarn(`update download: ${error}`)
      this.ready = ready(install)
      this.show({ kind: 'failed', error })
      if (asked) this.emit('notice', { kind: 'download_failed', error })
    }
    this.arm()
  }

  /** Told once per hundredth. */
  private progress(part: number): void {
    if (this.phase.kind !== 'downloading' || part - this.phase.part < 0.01) return
    this.phase = { kind: 'downloading', part }
    this.emit('change')
  }

  /** Offer the version that is held back now. */
  async skipDelay(): Promise<void> {
    if (!this.offer) return
    this.host.skipDelay(this.offer.version)
    await this.check(true)
  }

  /** The user wants to restart with the staged version. False when it is not there any more: the app then goes on. */
  async wantRestart(): Promise<boolean> {
    if (this.install.kind === 'manual' || !this.ready || this.downloading || this.quitting) return false
    if (ready(this.install)) return (this.reopen = true)
    await forgetReady()
    this.ready = null
    this.show({ kind: this.offer ? 'available' : 'idle' })
    return false
  }

  /** The quit was called off. */
  stay(): void {
    this.reopen = false
  }

  /** The last thing before the app ends. Quitting during a download applies nothing: what was staged may be half replaced. */
  async quit(): Promise<void> {
    if (this.quitting) return
    this.quitting = true
    if (this.timer) clearTimeout(this.timer)
    const { install, downloading } = this
    downloading?.abort()
    if (install.kind === 'manual' || this.phase.kind === 'unavailable') return
    const wanted = this.reopen || this.host.prefs().mode === 'auto'
    const staged = wanted && !downloading ? ready(install) : null
    if (staged) await this.beside(() => apply(staged, install, this.reopen))
    else if (this.reopen) await open(install.program)
  }

  /** The page of the version found, or of this one. */
  page(): string {
    return this.offer?.page ?? releasePage(VERSION)
  }

  private busy(): boolean {
    return this.phase.kind === 'unavailable' || this.quitting || this.downloading !== null
  }

  /** What there is to say; a staged version comes before all but a newer one, a failure and a check the user waits for. */
  private show(phase: Phase): void {
    const { ready } = this
    const newerOffered = phase.kind === 'available' && ready?.version !== this.offer?.version
    this.phase = ready && !newerOffered && phase.kind !== 'failed' && phase.kind !== 'checking' ? { kind: 'ready' } : phase
    this.emit('change')
  }

  /** One timer, for the next check; none while the user has checks turned off. */
  private arm(secs = this.outdated ? 0 : nextCheckIn(this.failed)): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.quitting || this.host.prefs().mode === 'off') return
    this.timer = setTimeout(() => void this.check(false), secs * 1000)
  }
}
