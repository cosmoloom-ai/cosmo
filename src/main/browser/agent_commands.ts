import fsp from 'node:fs/promises'
import path from 'node:path'
import { nativeImage } from 'electron'
import { MethodError } from '../../core/control'
import { invalid } from '../../core/pane_api/errors'
import { sleep } from '../../core/util/async'
import { inside } from '../../core/util/paths'
import { type Device, MOST_TABS, type PageScheme } from '../../shared/browser'
import type { Use } from './agent'
import { click, hover, press, readKey, settled } from './hands'
import { choose, nameOf, pointOf, prepare, scroll, traceOf } from './in_page'
import { lineOf } from './log'

export interface Command {
  /** It changes the page, or what the user sees of it. */
  acts: boolean
  /** It works without a page. */
  opens?: boolean
  /** It can answer the question a page waits with. */
  answersDialog?: boolean
  run(use: Use): Promise<object>
}

/** The most characters of a snapshot, and of what a script gives back. */
const [OUTLINE, RESULT] = [12_000, 10_000]
const [WAIT_MS, LONGEST_WAIT_MS] = [10_000, 120_000]
/** After a refused request a page in which nothing moves is waited for this long, or this part of the time that was asked for. */
const [STILL_MS, STILL_PART] = [1500, 1 / 5]
/** A script may wait for something itself. */
const SCRIPT_MS = 20_000
/** A page of any length fits into a picture up to here. */
const TALLEST = 12_000

const oneOf = <T extends string>(use: Use, name: string, all: readonly T[]): T | null => {
  const value = use.params.text(name)
  if (value !== null && !all.includes(value as T)) throw invalid(`\`${name}\` is one of ${all.join(', ')}`)
  return value as T | null
}

export const COMMANDS: Record<string, Command> = {
  open: {
    acts: true, opens: true,
    async run(use) {
      const { browser, params } = use
      const [device, scheme] = [oneOf<Device>(use, 'device', ['full', 'tablet', 'phone']), oneOf<PageScheme>(use, 'colors', ['system', 'light', 'dark'])]
      const [go, tab] = [oneOf(use, 'go', ['back', 'forward', 'reload', 'close']), params.text('tab')]
      const typed = params.text('url')
      if (tab !== null && tab !== 'new' && !browser.tabs.some(({ id }) => id === tab)) throw new MethodError('not_found', `tab ${tab} not found`)
      if (go === 'close') {
        const closed = tab ?? browser.active?.id
        if (!closed || closed === 'new') throw new MethodError('not_found', 'there is no tab to close')
        browser.closeTab(closed)
        return use.answer({ closed })
      }
      if (tab === 'new' && typed === null) throw invalid('a new tab needs an address')
      if (tab === 'new' && browser.active?.url && browser.tabs.length >= MOST_TABS) throw new MethodError('too_many_tabs', `there are ${MOST_TABS} tabs, and no more fit: close one first`)
      if (device || scheme) browser.setLook({ ...(device && { device }), ...(scheme && { scheme }) })
      if (tab !== null && tab !== 'new') browser.select(tab)
      if (typed !== null || !(go || tab || browser.active?.url)) {
        const url = typed === null ? ((await use.starts()).servers[0]?.url ?? null) : await use.address(typed)
        if (url === null) throw new MethodError('no_server', await hint(use))
        await use.maySee(url)
        use.say('open', url)
        if (tab === 'new' && browser.active?.url) browser.openTab(url, false)
        else browser.go(url)
      } else {
        await use.ready(false)
        if (go) use.say('open', go)
        if (go) use.tab[go]()
      }
      await use.orDialog(settled(use.tab, 15_000))
      return use.outcome()
    }
  },

  snapshot: {
    acts: false,
    async run(use) {
      use.say('look')
      const within = await use.target()
      const { text, left } = await use.read({ most: OUTLINE, controls: use.params.is('controls'), ...(within !== null && { within }) })
      return use.answer({ page: text, ...(left > 0 && { left_out: left }) })
    }
  },

  click: {
    acts: true,
    async run(use) {
      const node = await use.need()
      const what = await use.cdp.call(node, nameOf)
      use.say('click', what)
      const at = await place(use, node)
      await use.act(node, async () => {
        if (use.params.is('hover')) await hover(use.tab, at)
        else await click(use.tab, at, { times: use.params.is('double') ? 2 : 1, button: use.params.is('right') ? 'right' : 'left' })
      })
      return use.outcome({ [use.params.is('hover') ? 'hovered' : 'clicked']: what })
    }
  },

  type: {
    acts: true, answersDialog: true,
    async run(use) {
      const { params, browser, tab, cdp } = use
      const typed = params.get('text')
      if (typeof typed !== 'string') throw invalid('`text` is required')
      const dialog = browser.asks.dialogOf(tab)
      if (dialog) {
        browser.asks.answer(dialog.id, typed)
        await settled(tab)
        return use.outcome({ answered: dialog.dialog })
      }
      const node = (await use.target(true)) ?? (await cdp.node('document.activeElement === document.body ? null : document.activeElement'))
      if (node === null) throw invalid('no field has the keyboard: name one with `ref`, `selector` or `text_of`')
      const what = await cdp.call(node, nameOf)
      use.say('type', what)
      await use.act(node, async () => {
        const chosen = await cdp.call(node, choose, typed)
        if (chosen === false) throw invalid(`the field has no value ${JSON.stringify(typed)}`)
        if (chosen) return
        const kind = await cdp.call(node, prepare, params.is('append'))
        if (kind === 'no') throw new MethodError('not_a_field', `${JSON.stringify(what)} takes no text`)
        if (kind === 'file') return void (await cdp.send('DOM.setFileInputFiles', { backendNodeId: node, files: files(typed, browser.folder) }))
        // An empty text takes away what is there.
        if (typed === '' && !params.is('append')) await press(tab, readKey('Backspace')!)
        else await cdp.send('Input.insertText', { text: typed })
      })
      if (params.is('enter')) await use.act(null, () => press(tab, readKey('Enter')!))
      return use.outcome({ typed_into: what })
    }
  },

  press: {
    acts: true, answersDialog: true,
    async run(use) {
      const { browser, tab, params } = use
      const key = params.need('key')
      const stroke = readKey(key)
      if (!stroke) throw invalid(`no key is called ${key}`)
      const dialog = browser.asks.dialogOf(tab)
      if (dialog) {
        if (stroke.key !== 'Enter' && stroke.key !== 'Escape') throw invalid('the page waits for an answer: press Enter or Escape')
        browser.asks.answer(dialog.id, stroke.key === 'Enter' ? dialog.value : null)
        await settled(tab)
        return use.outcome({ answered: dialog.dialog })
      }
      use.say('press', key)
      const node = await use.target(true)
      if (node !== null) await use.cdp.send('DOM.focus', { backendNodeId: node })
      await use.act(node, () => press(tab, stroke))
      return use.outcome({ pressed: key })
    }
  },

  scroll: {
    acts: true,
    async run(use) {
      const node = await use.target()
      const to = oneOf(use, 'to', ['up', 'down', 'top', 'bottom']) ?? (node === null ? 'down' : 'here')
      use.say('scroll', to)
      const at = await use.cdp.call(node ?? (await use.cdp.node('document.documentElement'))!, scroll, to)
      await sleep(120)
      return use.answer({ scrolled_to: at })
    }
  },

  wait: {
    acts: false,
    async run(use) {
      const { params, tab, cdp, gone } = use
      const [text, without, selector, url] = [params.text('text'), params.text('gone'), params.text('selector'), params.text('url')]
      const limit = Math.min(LONGEST_WAIT_MS, params.number('timeout_ms') ?? WAIT_MS)
      if ([text, without, selector, url].every((one) => one === null)) throw invalid('`text`, `gone`, `selector` or `url` is required')
      use.say('wait', text ?? without ?? selector ?? url ?? '')
      const has = (words: string): string => `document.body?.innerText.replace(/\\s+/g, ' ').includes(${JSON.stringify(words.replace(/\s+/g, ' '))})`
      const test = [text !== null && has(text), without !== null && `!${has(without)}`, selector !== null && `!!document.querySelector(${JSON.stringify(selector)})`].filter(Boolean).join(' && ') || 'true'
      const start = performance.now()
      let trace: number | null | undefined = null
      let movedAt = start
      for (;;) {
        // Between two pages there is nothing to ask.
        const there = !tab.loading && (url === null || tab.url.includes(url)) && (await use.orDialog(cdp.evaluate<boolean>(test)).catch(() => false))
        const waited = Math.round(performance.now() - start)
        if (there || use.browser.asks.dialogOf(tab)) return use.outcome({ waited_ms: waited })
        if (gone.aborted || use.browser.acting?.paused) return use.answer()
        const { refused } = use
        const why = refused && `the page sent ${JSON.stringify(refused.request)}, which failed (${refused.why})`
        if (waited > limit) throw new MethodError('timeout', `it did not come within ${limit} ms${why ? `; ${why}` : ''}`)
        if (why) {
          const now = await use.orDialog(cdp.evaluate<number>(`(${traceOf.toString()})()`)).catch(() => null)
          if (now !== trace || use.isUnderWay) [trace, movedAt] = [now, performance.now()]
          else if (performance.now() - movedAt > Math.max(STILL_MS, limit * STILL_PART)) {
            // Who waits again knows better: then it is waited for to the end.
            tab.log.refused = null
            throw new MethodError('refused', `it did not come: ${why}, and nothing has moved since`)
          }
        }
        await sleep(100, gone)
      }
    }
  },

  screenshot: {
    acts: false,
    async run(use) {
      use.say('picture')
      const { cdp, params, browser, filesDir } = use
      const node = await use.target()
      const asked = params.text('path')
      if (asked !== null && !use.caller.mayAct) throw new MethodError('only_looking', 'this session may only look (plan): leave `path` out, the picture is kept with the session')
      const file = asked === null ? path.join(filesDir, `page-${Date.now().toString(36)}.png`) : path.resolve(browser.folder, asked)
      if (!/\.(png|jpe?g)$/i.test(file)) throw invalid('the picture is a .png or .jpg')
      if (asked !== null && !inside(path.dirname(file), browser.folder)) throw new MethodError('outside', 'a picture is saved only in the folder of the task')
      const { cssVisualViewport: seen, cssContentSize: all } = await cdp.send<{ cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }; cssContentSize: { width: number; height: number } }>('Page.getLayoutMetrics')
      const isFull = params.is('full')
      const box = node === null ? null : await cdp.call(node, function () {
        this.scrollIntoView({ block: 'nearest', behavior: 'instant' })
        const { x, y, width, height } = this.getBoundingClientRect()
        return { x: x + scrollX, y: y + scrollY, width, height }
      })
      const area = box ?? (isFull ? { x: 0, y: 0, width: all.width, height: Math.min(TALLEST, all.height) } : { x: seen.pageX, y: seen.pageY, width: seen.clientWidth, height: seen.clientHeight })
      if (area.width < 1 || area.height < 1) throw new MethodError('not_visible', 'the element is not visible')
      const { data } = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: isFull || box !== null, clip: { ...area, scale: 1 } })
      // One point of the page is one of the picture: more only costs whoever looks at it.
      const taken = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
      const [width, height] = [Math.round(area.width), Math.round(area.height)]
      const picture = taken.getSize().width > width ? taken.resize({ width, height, quality: 'best' }) : taken
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await fsp.writeFile(file, /\.png$/i.test(file) ? picture.toPNG() : picture.toJPEG(85))
      return use.answer({ path: file, width, height })
    }
  },

  console: {
    acts: false,
    async run(use) {
      use.say('log')
      const { log } = use.tab
      if (use.params.is('requests')) {
        const sent = log.requests.map(({ method, status, url, count }) => `${method} ${url} ${status}${count > 1 ? ` ×${count}` : ''}`).join('\n')
        return use.answer({ page: sent || '(the scripts of the page sent no requests)' })
      }
      const all = use.params.is('all')
      const lines = log.entries.filter(({ level }) => all || level !== 'info').slice(-60)
      const page = lines.map(lineOf).join('\n')
      if (use.params.is('clear')) log.clear()
      return use.answer({ page: page || '(nothing)' })
    }
  },

  evaluate: {
    acts: true,
    async run(use) {
      const code = use.params.need('code')
      use.say('run', code.length > 80 ? `${code.slice(0, 80)}…` : code)
      const value = await use.orDialog(use.cdp.evaluate(code, { gesture: true, limit: SCRIPT_MS })).catch((e: Error) => {
        throw new MethodError('script_failed', `the script failed: ${JSON.stringify(e.message.slice(0, 600))}`)
      })
      const text = value === undefined ? 'undefined' : typeof value === 'string' ? value : JSON.stringify(value, null, 1)
      return use.answer({ page: text.length > RESULT ? `${text.slice(0, RESULT)}…` : text })
    }
  }
}

const hint = async (use: Use): Promise<string> => {
  const { commands, file } = await use.starts()
  const start = commands[0] ? `start one (\`${commands[0]}\`)` : 'start one'
  return `no program of this task serves a page yet: ${start} and open it again, or give an address${file ? ` (there is ${file})` : ''}`
}

/** Where to press, once the element is in view and nothing lies over it. */
async function place(use: Use, node: number): Promise<{ x: number; y: number }> {
  let at = await use.cdp.call(node, pointOf, 'nearest')
  // A bar that stays at the edge covers what was scrolled only just into view.
  if ('covered' in at) at = await use.cdp.call(node, pointOf, 'center')
  // Things slide in; what covers it may be on its way out.
  for (let tries = 0; !('x' in at) && tries < 5; tries++) {
    await sleep(100)
    at = await use.cdp.call(node, pointOf, 'nearest')
  }
  if ('x' in at) return at
  throw 'covered' in at ? new MethodError('covered', `something lies over it: ${JSON.stringify(at.covered)}`) : new MethodError('not_visible', 'the element is not visible')
}

/** Files for an upload, one a line: only the task's own. */
function files(text: string, folder: string): string[] {
  const all = text.split('\n').map((line) => line.trim()).filter(Boolean).map((file) => path.resolve(folder, file))
  const wrong = all.find((file) => !inside(file, folder))
  if (wrong) throw new MethodError('outside', `${wrong} is not in the folder of the task`)
  return all
}
