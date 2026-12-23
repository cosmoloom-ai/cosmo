import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isLocal, readAddress, siteOf } from '../../core/browser/address'
import { MethodError } from '../../core/control'
import { invalid } from '../../core/pane_api/errors'
import { type Limiter, limiter, sleep } from '../../core/util/async'
import { inside } from '../../core/util/paths'
import type { Ask, Deed, DeedKind, Starts } from '../../shared/browser'
import type { Params } from '../control/method'
import { isAllowedFile } from './guard'
import { settled } from './hands'
import { type Command, COMMANDS } from './agent_commands'
import { byText } from './in_page'
import { hideHighlight, highlight } from './point'
import type { Tab } from './tab'
import type { TaskBrowser } from './task_browser'

/** Who asks: a session, and whether it may do more than look. */
export interface Caller {
  session: string
  agent: string
  name: string
  mayAct: boolean
}

/** An agent counts as using the browser this long after its last command. */
const USES_MS = 20_000
/** How long an agent waits for the user to allow a site. */
const ASKED_MS = 45_000

/** An agent's side of a browser: one command after the other, in the page the user sees. */
export class AgentUse {
  private readonly turn: Limiter = limiter(1)
  private timer: NodeJS.Timeout | null = null

  constructor(readonly browser: TaskBrowser, readonly starts: () => Promise<Starts>, readonly filesDir: (session: string) => string) {}

  run(caller: Caller, name: string, params: Params, gone: AbortSignal): Promise<object> {
    const command = COMMANDS[name]
    if (!command) throw new MethodError('unknown_method', `unknown method \`browser.${name}\``)
    if (command.acts && !caller.mayAct) throw new MethodError('only_looking', 'this session may only look (plan): snapshot, screenshot, console and wait. What has to be opened or pressed, the user does.')
    return this.turn(() => this.one(caller, command, params, gone))
  }

  private async one(caller: Caller, command: Command, params: Params, gone: AbortSignal): Promise<object> {
    const { browser } = this
    const paused = (): void => {
      if (browser.acting?.paused) throw new MethodError('user_has_browser', 'the user has taken the browser over. Leave it to them and go on with something else, or end your turn and say what you wanted to check.')
    }
    paused()
    if (gone.aborted) throw new MethodError('timeout', 'nobody waits any more')
    const use = new Use(this, caller, params, gone)
    try {
      if (!command.opens) await use.ready(command.answersDialog ?? false)
      const answer = await command.run(use)
      paused()
      return answer
    } finally {
      this.rest(caller)
    }
  }

  /** After its last command an agent is not shown as using the browser for long. */
  private rest({ session }: Caller): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      const { acting } = this.browser
      if (acting && acting.session === session && !acting.paused) this.browser.setActing(null)
    }, USES_MS)
    this.timer.unref()
  }

  /** The agent's turn is over: nobody has to give anything back. */
  ended(session: string): void {
    if (this.browser.acting?.session === session) this.browser.setActing(null)
  }
}

/** One command at work. */
export class Use {
  private errorsBefore = 0

  constructor(private readonly desk: AgentUse, readonly caller: Caller, readonly params: Params, readonly gone: AbortSignal) {
    this.errorsBefore = this.browser.active?.log.errors ?? 0
  }

  get browser(): TaskBrowser {
    return this.desk.browser
  }
  get tab(): Tab {
    const tab = this.browser.active
    if (!tab?.url) throw new MethodError('no_page', 'no page is open in the browser of this task (open one: `cosmo browser open`, or the tool browser_open)')
    return tab
  }
  get cdp() {
    return this.tab.cdp!
  }
  starts = (): Promise<Starts> => this.desk.starts()
  get filesDir(): string {
    return this.desk.filesDir(this.caller.session)
  }

  /** The page is awake, of a site the agent may use, and does not wait for an answer. */
  async ready(answersDialog: boolean): Promise<void> {
    const { tab } = this
    await this.maySee(tab.url)
    const dialog = this.browser.asks.dialogOf(tab)
    if (dialog && !answersDialog) throw new MethodError('dialog_open', `the page waits for an answer to its ${dialog.dialog} (${JSON.stringify(dialog.text)}): press Enter or Escape first`)
    this.say(null)
    const sleeps = !tab.contents
    tab.wake()
    this.browser.settle()
    if (sleeps) await settled(tab)
    if (tab.failure) throw new MethodError('page_failed', `${tab.failure.url} could not be opened (${tab.failure.code})`)
  }

  /** Sites that are not of this computer belong to the user: they went there themselves, or are asked. */
  async maySee(url: string): Promise<void> {
    if (isLocal(url) || url.startsWith('file:') || url === 'about:blank' || this.browser.sites.has(siteOf(url))) return
    const site = siteOf(url)
    const { asks } = this.browser
    const answer = asks.current?.kind === 'site' ? null : await Promise.race([asks.put({ kind: 'site', site, url, agent: this.caller.name }, null), sleep(ASKED_MS, this.gone).then(() => undefined)])
    if (answer === undefined || answer === null) {
      if (answer === null) throw new MethodError('site_not_allowed', `the user has not allowed ${site} for agents`)
      const open: Ask | null = asks.current
      if (open?.kind === 'site') asks.answer(open.id, null)
      throw new MethodError('site_not_allowed', `the user was asked whether you may use ${site} and has not answered`)
    }
    this.browser.sites.add(site)
  }

  /** What the user sees of it. */
  say(kind: DeedKind | null, what = ''): void {
    const { session, agent, name } = this.caller
    const did: Deed | null = kind ? { kind, what } : this.browser.acting?.session === session ? this.browser.acting.did : null
    this.browser.setActing({ session, agent, name, did, paused: false })
  }

  /** The element a command is about: a reference of the snapshot, a CSS selector, or a text it shows. */
  async target(): Promise<number | null> {
    const { params, tab, cdp } = this
    const [ref, selector, words] = [params.text('ref'), params.text('selector'), params.text('text_of')]
    if (ref !== null) {
      const node = tab.refs.node(ref)
      if (node === null) throw new MethodError('unknown_ref', `${ref} is not on this page (take a new snapshot)`)
      return node
    }
    if (selector !== null) {
      const node = await cdp.node(`document.querySelector(${JSON.stringify(selector)})`).catch(() => {
        throw invalid(`${selector} is not a CSS selector`)
      })
      if (node === null) throw new MethodError('not_found', `nothing on the page matches ${selector}`)
      return node
    }
    if (words === null) return null
    const node = await cdp.node(`(${byText.toString()})(${JSON.stringify(words)})`)
    if (node === null) throw new MethodError('not_found', `nothing on the page shows ${JSON.stringify(words)}`)
    return node
  }

  async need(): Promise<number> {
    const node = await this.target()
    if (node === null) throw invalid('`ref`, `selector` or `text_of` is required')
    return node
  }

  /** Does it with the user watching: the element is marked meanwhile, and the press does not count as theirs. */
  async act(node: number | null, work: () => Promise<void>): Promise<void> {
    const { browser, cdp, tab } = this
    if (node !== null) await highlight(cdp, { node }).catch(() => {})
    browser.byAgent = true
    try {
      // A page that asks something stops in the middle of the press.
      await this.orDialog(work())
      browser.byAgent = false
      await this.orDialog(settled(tab))
    } finally {
      browser.byAgent = false
      if (node !== null) setTimeout(() => tab.contents && hideHighlight(cdp), 600)
    }
  }

  orDialog<T>(work: Promise<T>): Promise<T | undefined> {
    const { browser, tab } = this
    return new Promise((resolve, reject) => {
      const off = browser.on('change', () => {
        if (!browser.asks.dialogOf(tab)) return
        off()
        resolve(undefined)
      })
      work.then(resolve, reject).finally(off)
    })
  }

  /** What every command says at the end: where the page is, and what came up. */
  answer(more: object = {}): object {
    const { browser } = this
    const tab = browser.active
    if (!tab) return more
    const dialog = browser.asks.dialogOf(tab)
    const errors = Math.max(0, tab.log.errors - this.errorsBefore) || (tab.log.errors < this.errorsBefore ? tab.log.errors : 0)
    return {
      ...more, url: tab.url, title: tab.title, ...(tab.failure && { failed: tab.failure.code }), ...(tab.loading && { loading: true }), ...(errors > 0 && { new_errors: errors }),
      ...(dialog && { dialog: { type: dialog.dialog, text: dialog.text } }), ...(browser.tabs.length > 1 && { tabs: browser.tabs.map(({ id, url, title }) => ({ id, url, title, active: id === tab.id })) })
    }
  }

  /** An address as agents write it: also a path of the site that is open or served, and a file of the task by its name. */
  async address(typed: string): Promise<string> {
    const file = path.resolve(this.browser.folder, typed)
    if (!/^[a-z]+:/i.test(typed) && inside(file, this.browser.folder) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return pathToFileURL(file).href
    const open = this.browser.active?.url ?? ''
    if (typed.startsWith('/')) {
      const site = isLocal(open) ? open : (await this.starts()).servers[0]?.url
      if (!site) throw invalid(`${typed}: no page of this task is open or served, and it has no such file`)
      return new URL(typed, site).href
    }
    const url = readAddress(typed)
    if (!url || url.startsWith('https://duckduckgo.com/')) throw invalid(`${typed} is not an address`)
    // The guard would stop it, too, but the page the user looks at would be gone.
    if (url.startsWith('file:') && !isAllowedFile(url, this.browser.folder)) throw new MethodError('outside', 'only files in the folder of the task open here')
    return url
  }
}
