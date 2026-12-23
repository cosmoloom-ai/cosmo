import { AppConfig, type ProviderSettings } from '../../core/config'
import { newId } from '../../core/model'
import { designContext } from '../../core/pipeline'
import * as screens from '../../core/screens'
import { Device, Screen } from '../../core/screens'
import type { Store } from '../../core/store'
import { Emitter } from '../../core/util/emitter'
import type { PlanAgent } from '../../shared/plan'
import type { ScreenAsk, ScreenJob } from '../../shared/screens'
import type { Settings } from '../settings'
import { text, why } from '../text'
import { markSent, notesText } from './notes'
import { pageOf } from './page'

interface Entry extends ScreenJob {
  root: string
  ask: ScreenAsk
  settings: ProviderSettings
}

/** A screen as it was before an agent changed it. */
interface Kept {
  screen: Screen
  html: string
}

const now = (): number => Math.floor(Date.now() / 1000)
/** Below the screen it is another design of. */
const VARIANT_GAP = 160

/** What agents design and change in the background: one screen at a time in each workspace, so that each sees the ones before. */
export class ScreenJobs extends Emitter<{ change: string; wrote: { root: string; does: ScreenAsk['do']; screen: string | null; error: string | null } }> {
  private entries: Entry[] = []
  private readonly busy = new Set<string>()
  private readonly before = new Map<string, Kept>()

  constructor(private readonly storeOf: (root: string) => Store, private readonly settings: Settings) {
    super()
  }

  of(root: string): ScreenJob[] {
    return this.entries.filter((entry) => entry.root === root)
      .map(({ id, does, screen, text: asked, device, agent, state, since, error }) => ({ id, does, screen, text: asked, device, agent, state, since, error }))
  }

  add(root: string, ask: ScreenAsk, who: PlanAgent): void {
    const config = this.settings.get()
    const settings = who ? AppConfig.provider(config, who.agent) : AppConfig.oneshotReady(config)
    if (who && who.model !== 'default') settings.default_model = who.model
    const entry = (screen: string | null, device: Device): Entry =>
      ({ id: newId('screen'), root, ask, settings, does: ask.do, screen, text: ask.request, device, agent: settings.kind, state: 'queued', since: now(), error: null })
    if (ask.do === 'new') this.entries.push(...ask.devices.map((device) => entry(null, device)))
    else {
      const screen = this.find(root, ask.name)
      this.entries = this.entries.filter((one) => one.root !== root || one.screen !== screen.name || one.state !== 'failed')
      this.entries.push(entry(screen.name, screen.device))
    }
    this.emit('change', root)
    void this.work(root)
  }

  private find(root: string, name: string): Screen {
    const screen = screens.list(this.storeOf(root)).find((one) => one.name === name)
    if (!screen) throw new Error(text('screens.gone'))
    return screen
  }

  /** One that waits is not started, the answer of one that runs is not used. */
  drop(root: string, ids: readonly string[]): void {
    this.entries = this.entries.filter((entry) => entry.root !== root || !ids.includes(entry.id))
    this.emit('change', root)
  }

  /** The screens whose last change by an agent can be taken back. */
  changed = (root: string): string[] => [...this.before.keys()].flatMap((key) => (key.startsWith(`${root}\n`) ? [key.slice(root.length + 1)] : []))

  undo(root: string, name: string): void {
    const key = `${root}\n${name}`
    const kept = this.before.get(key)
    if (!kept) throw new Error(text('screens.nothing_to_undo'))
    const store = this.storeOf(root)
    const { x, y } = this.find(root, name)
    screens.save(store, { ...kept.screen, ...(x !== undefined && { x }), ...(y !== undefined && { y }) }, kept.html)
    this.before.delete(key)
  }

  private async work(root: string): Promise<void> {
    if (this.busy.has(root)) return
    this.busy.add(root)
    for (;;) {
      const next = this.entries.find((entry) => entry.root === root && entry.state === 'queued')
      if (!next) break
      Object.assign(next, { state: 'working', since: now() })
      this.emit('change', root)
      try {
        const made = await this.run(next)
        this.entries = this.entries.filter((entry) => entry !== next)
        if (made) this.emit('wrote', { root, does: next.does, screen: made, error: null })
      } catch (error) {
        Object.assign(next, { state: 'failed', error: why(error) })
        this.emit('wrote', { root, does: next.does, screen: next.screen, error: next.error })
      }
      this.emit('change', root)
    }
    this.busy.delete(root)
  }

  /** The name of the screen it made or changed; null when nobody wants it any more. */
  private async run(entry: Entry): Promise<string | null> {
    const { root, ask, device, settings } = entry
    const store = this.storeOf(root)
    const all = screens.list(store)
    const shown = screens.chosen(all)
    const { complete } = await import('../../core/providers')
    const answer = async (prompt: string): Promise<string | null> => {
      const reply = await complete(settings, 'default', prompt, root)
      return this.entries.includes(entry) ? screens.extractHtml(reply) : null
    }
    if (ask.do === 'new') {
      const html = await answer(screens.prompt(ask.request, device, designContext(store), null, shown))
      if (!html) return null
      const title = screens.htmlTitle(html) ?? ask.request.trim().split(/\s+/).slice(0, 6).join(' ')
      return screens.save(store, { ...Screen.default(), title, prompt: ask.request, device }, html).name
    }
    const screen = this.find(root, ask.name)
    const old = await pageOf(store, screen.name)
    if (ask.do === 'variant') {
      const html = await answer(screens.prompt(screens.variantRequest(screen, old, ask.request), device, designContext(store), null, shown.filter(({ name }) => name !== screen.name)))
      if (!html) return null
      const others = screens.list(store).filter((one) => one.variant_of === screen.name)
      const place = screen.x === undefined ? {} : { x: screen.x, y: Math.max(screen.y ?? 0, ...others.map(({ y = 0 }) => y)) + Device.size(device)[1] + VARIANT_GAP }
      return screens.save(store, { ...Screen.default(), title: screen.title, prompt: ask.request || screen.prompt, device, variant_of: screen.name, ...place }, html).name
    }
    const html = await answer(screens.prompt(notesText(store, screen.name, ask.request, ask.notes), device, designContext(store), old, shown.filter(({ name }) => name !== screen.name)))
    if (!html) return null
    if ((await pageOf(store, screen.name)) !== old) throw new Error(text('screens.changed_meanwhile'))
    this.before.set(`${root}\n${screen.name}`, { screen, html: old })
    screens.save(store, this.find(root, screen.name), html)
    markSent(store, screen.name, ask.notes)
    return screen.name
  }
}
