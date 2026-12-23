import fsp from 'node:fs/promises'
import path from 'node:path'
import { configDir } from '../config/dir'
import { MethodError } from '../control_messages'
import { limiter, sleep } from '../util/async'
import { reason } from '../util/paths'
import { appName, describeApp, describeWindow, findWindow, type Target, windowsOf } from './apps'
import type { Act, Desktop, Window } from './desktop'
import { checkKey } from './keys'
import { type Params, required } from './params'
import { buildTree, diffLines, type Element, MAX_DEPTH, queryLines, renderLine, subtree, type Tree, treeText } from './tree'

/** Elements a snapshot lists; more when an agent looks into one element. */
const MAX_NODES = 1200
const MAX_NODES_INSIDE = 5000
/** Containers without a line are read too. */
const UNLISTED = 4
/** An app needs a moment to show what an action did. */
const SETTLE_MS = 250
const RAISE_MS = 150
const POLL_MS = 300
const KEPT_SHOTS = 20
const KEPT_SNAPSHOTS = 20

/** The last time an agent saw a window: what its element numbers mean. */
interface Snapshot {
  pid: number
  limit: number
  lines: string[]
  elements: Pick<Element, 'role' | 'name'>[]
}

const ACTS: Record<string, Act> = { invoke: 'invoke', toggle: 'toggle', select: 'select', expand: 'expand', collapse: 'collapse', scrolltovisible: 'show' }
/** What a click does to an element that knows how, the first that it can. */
const CLICKS: [action: string, act: Act][] = [['Invoke', 'invoke'], ['Toggle', 'toggle'], ['Select', 'select'], ['Expand', 'open']]
const DIRECTIONS: Record<string, [across: number, down: number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }

const invalid = (message: string): MethodError => new MethodError('invalid_argument', message)
const unsupported = (message: string): MethodError => new MethodError('action_unsupported', message)

/** The commands of `cosmo computer` on a desktop. */
export class Control {
  private readonly snapshots = new Map<number, Snapshot>()
  /** One command after another: an element is meant by its place in the last read of all. */
  private readonly turn = limiter(1)

  constructor(private readonly desktop: Desktop) {}

  run(command: string, p: Params): Promise<object> {
    return command === 'wait' ? this.wait(p) : this.turn(() => this.command(command, p))
  }

  private async command(command: string, p: Params): Promise<object> {
    switch (command) {
      case 'list-apps': {
        const byPid = new Map((await this.desktop.windows()).reverse().map((w) => [w.pid, w]))
        return { apps: [...byPid.values()].reverse().map(describeApp) }
      }
      case 'list-windows': {
        const windows = windowsOf(required(p.app, 'app'), await this.desktop.windows())
        return { app: describeApp(windows[0]!), windows: windows.map(describeWindow) }
      }
      case 'get-app-state':
        return this.look(p)
      case 'press-key':
      case 'hotkey': {
        const key = checkKey(required(p.key, 'key'), p.allow_system_shortcut, this.desktop.system)
        return this.withKeys(p, 'a key press', () => this.desktop.press(key))
      }
      case 'type-text':
        if (p.element_index === null) {
          const text = required(p.text, 'text')
          return this.withKeys(p, 'typing without --element-index', () => this.desktop.type(text))
        }
        break
      case 'click':
        if (p.element_index === null) return this.clickPoint(p)
    }
    return this.withElement(command, p)
  }

  // Seeing.

  private async read(window: Window, limit: number): Promise<Tree> {
    return buildTree(await this.desktop.read(window.id, limit * UNLISTED), limit)
  }

  private remember({ id, pid }: Window, limit: number, tree: Tree): void {
    this.snapshots.delete(id)
    this.snapshots.set(id, { pid, limit, lines: tree.lines, elements: tree.elements.map(({ role, name }) => ({ role, name })) })
    if (this.snapshots.size > KEPT_SNAPSHOTS) this.snapshots.delete(this.snapshots.keys().next().value!)
  }

  private async look(p: Params): Promise<object> {
    const target = await findWindow(this.desktop, p)
    const [window] = target
    const limit = p.element_index === null ? MAX_NODES : MAX_NODES_INSIDE
    const tree = await this.read(window, limit)
    this.remember(window, limit, tree)
    if (p.element_index !== null && !tree.elements[p.element_index])
      throw new MethodError('element_not_found', `no element ${p.element_index}; run get-app-state again`)

    let lines = p.element_index === null ? tree.lines : subtree(tree, p.element_index)
    if (p.query?.trim()) lines = queryLines(lines, p.query.trim())
    const max = p.max_elements ?? lines.length
    if (lines.length > max) lines = [...lines.slice(0, max), `... ${lines.length - max} more not shown (--max-elements)`]
    return { snapshot: describe(target, tree, lines, limit, p.element_index), ...(await this.picture(window, p)) }
  }

  private async picture(window: Window, p: Params): Promise<{ screenshot: object | null; screenshotStatus: object }> {
    if (p.no_screenshot) return { screenshot: null, screenshotStatus: { state: 'skipped', reason: 'no_screenshot_flag' } }
    try {
      if (window.minimized) throw new Error('the window is minimized')
      const folder = path.join(configDir(), 'computer', 'shots')
      const file = path.join(folder, `${window.id}-${Date.now()}.png`)
      await fsp.mkdir(folder, { recursive: true })
      const [width, height] = await this.desktop.capture(window, file)
      await keepNewest(folder, KEPT_SHOTS)
      // On a sharp display of a Mac a point has several pixels.
      const scale = Math.round((width / (window.right - window.left)) * 100) / 100
      return { screenshot: { path: file, format: 'png', width, height, scale }, screenshotStatus: { state: 'captured' } }
    } catch (e) {
      return { screenshot: null, screenshotStatus: { state: 'failed', code: 'screenshot_failed', message: reason(e) } }
    }
  }

  // Acting on an element.

  private async withElement(command: string, p: Params): Promise<object> {
    const target = await findWindow(this.desktop, p)
    const element = required(p.element_index, 'element-index')
    if (command === 'click') await this.click(target[0], element, p)
    else await this.change(command, await this.element(target[0], element), p)
    return this.after(target, p)
  }

  /** The element an agent saw as number `index`, read again; refused when something else is there now. */
  private async element(window: Window, index: number): Promise<{ element: Element; tree: Tree }> {
    const seen = this.snapshots.get(window.id)
    if (seen?.pid !== window.pid) throw new MethodError('no_snapshot', 'run get-app-state for this window first')
    const before = seen.elements[index]
    if (!before) throw new MethodError('element_not_found', `element ${index} is not in the latest get-app-state`)
    const tree = await this.read(window, seen.limit)
    const element = tree.elements[index]
    if (element?.role !== before.role || element.name !== before.name) {
      throw new MethodError('stale_element', `element ${index} (${before.role} ${before.name}) changed; run get-app-state again`)
    }
    return { element, tree }
  }

  private async click(window: Window, index: number, p: Params): Promise<void> {
    const { element } = await this.element(window, index)
    const known = CLICKS.find(([action]) => element.actions.includes(action))
    if (await this.desktop.act(element.raw, known?.[1] ?? 'default')) return
    await this.bringToFront(window, p, 'clicking this element')
    // In front, and no longer minimized, it may be somewhere else.
    const { rect } = (await this.element(window, index)).element
    const [left, top, right, bottom] = rect
    if (right <= left || bottom <= top) throw unsupported(`element ${index} is not on the screen`)
    await this.pointer(window, (left + right) / 2, (top + bottom) / 2)
  }

  private async change(command: string, { element, tree }: { element: Element; tree: Tree }, p: Params): Promise<void> {
    const { index, raw, takes, actions } = element
    const act = (what: Act, text?: string): Promise<boolean> => this.desktop.act(raw, what, text)
    switch (command) {
      case 'set-value': {
        const value = required(p.value, 'value')
        if (takes.includes('text')) await act('write', value)
        else if (takes.includes('number')) {
          if (!value.trim() || !Number.isFinite(Number(value))) throw invalid('this element takes a number')
          await act('number', String(Number(value)))
        } else if (actions.includes('Select')) await act('select')
        else throw unsupported(`element ${index} takes no value`)
        return
      }
      case 'type-text': {
        const text = required(p.text, 'text')
        if (!takes.includes('text')) throw unsupported(`element ${index} is not a text field`)
        await act('append', text)
        return
      }
      case 'scroll': {
        const direction = p.direction ?? 'down'
        const way = Object.hasOwn(DIRECTIONS, direction) ? DIRECTIONS[direction] : undefined
        if (!way) throw invalid(`direction \`${direction}\`: up, down, left or right`)
        const at = scrolls(tree, raw)
        if (at === null) throw unsupported(`nothing scrolls at element ${index}`)
        await this.desktop.scroll(at, ...way, Math.min(Math.max(p.pages ?? 1, 1), 20))
        return
      }
      case 'perform-secondary-action': {
        const name = required(p.action, 'action')
        const what = Object.hasOwn(ACTS, name.toLowerCase()) ? ACTS[name.toLowerCase()] : undefined
        if (!what) throw invalid(`action \`${name}\`: Invoke, Toggle, Select, Expand, Collapse or ScrollToVisible`)
        if (!actions.some((action) => action.toLowerCase() === name.toLowerCase())) throw unsupported(`element ${index} has no ${name}`)
        await act(what)
      }
    }
  }

  // The real keyboard and pointer.

  private async withKeys(p: Params, what: string, send: () => Promise<boolean>): Promise<object> {
    const target = await findWindow(this.desktop, p)
    await this.bringToFront(target[0], p, what)
    if (!(await send())) throw new MethodError('input_failed', 'the system refused the input (another window or a program with more rights has it)')
    return this.after(target, p)
  }

  private async clickPoint(p: Params): Promise<object> {
    if (p.x === null || p.y === null) throw invalid('click needs --element-index or --x and --y')
    const target = await findWindow(this.desktop, p)
    await this.bringToFront(target[0], p, 'a coordinate click')
    await this.pointer(target[0], p.x, p.y)
    return this.after(target, p)
  }

  private async pointer(window: Window, x: number, y: number): Promise<void> {
    const outcome = await this.desktop.click(window.id, Math.round(x), Math.round(y))
    if (outcome === 'elsewhere') throw invalid(`the window is not at ${Math.round(x)}, ${Math.round(y)}`)
    if (outcome === 'blocked') throw new MethodError('input_failed', 'the system refused the click')
  }

  /** Real input goes to the window in front; an agent changes which one that is only with `--restore-window`. */
  private async bringToFront(window: Window, p: Params, what: string): Promise<void> {
    if ((await this.desktop.foreground()) === window.id) return
    if (!p.restore_window) {
      throw new MethodError(
        'window_not_foreground',
        `${what} needs the real keyboard or pointer and the window is not in front; ask the user before passing --restore-window`
      )
    }
    await this.desktop.raise(window.id)
    await sleep(RAISE_MS)
    if ((await this.desktop.foreground()) !== window.id) throw new MethodError('window_not_foreground', 'the window could not be brought to the front')
  }

  /** What an action changed. It was done: nothing that fails here makes it a failure that the agent would try again. */
  private async after([window, index]: Target, p: Params): Promise<object> {
    await sleep(SETTLE_MS)
    const seen = this.snapshots.get(window.id)
    const limit = seen?.limit ?? MAX_NODES
    try {
      const [front, windows] = [await this.desktop.foreground(), await this.desktop.windows()]
      const action = { ok: true, delivery: front === window.id ? 'foreground' : 'background' }
      const now = windows.find((w) => w.id === window.id)
      if (!now) return { action, snapshot: null }
      const tree = await this.read(now, limit)
      this.remember(now, limit, tree)
      const snapshot = describe([now, index], tree, p.full_tree ? tree.lines : diffLines(seen?.lines ?? [], tree.lines), limit)
      return { action, snapshot: p.full_tree ? snapshot : { ...snapshot, treeDiff: true } }
    } catch {
      return { action: { ok: true, delivery: 'background' }, snapshot: null }
    }
  }

  // Waiting.

  private async wait(p: Params): Promise<object> {
    if ([p.text, p.enabled, p.window_title].every((said) => !said?.trim())) throw invalid('wait needs --text, --enabled or --window-title')
    if (!p.window_title) required(p.app, 'app')
    const timeout = Math.min(p.timeout ?? 10_000, 120_000)
    const until = Date.now() + timeout
    for (;;) {
      const seen = await this.turn(() => this.check(p)).catch((e: MethodError) => {
        // The app or its window may still come.
        if (!['app_not_found', 'window_not_found', 'accessibility_error', 'timeout'].includes(e.code)) throw e
        return null
      })
      if (seen) return seen
      if (Date.now() >= until) throw new MethodError('wait_timeout', `not seen within ${timeout} ms`)
      await sleep(POLL_MS)
    }
  }

  /** What `wait` waits for, when it is there. */
  private async check(p: Params): Promise<object | null> {
    const holds = (text: string, part: string): boolean => text.toLowerCase().includes(part.trim().toLowerCase())
    if (p.window_title) {
      const all = await this.desktop.windows()
      const windows = p.app ? windowsOf(p.app, all) : all
      const at = windows.findIndex((w) => holds(w.title, p.window_title!))
      return at < 0 ? null : { matched: 'window', windows: [describeWindow(windows[at]!, at)] }
    }
    const [window] = await findWindow(this.desktop, p)
    const tree = await this.read(window, MAX_NODES)
    const found = (lines: string[], matched: string): object => {
      this.remember(window, MAX_NODES, tree)
      return { matched, lines }
    }
    if (p.text) {
      const lines = queryLines(tree.lines, p.text.trim())
      return lines.length ? found(lines, 'text') : null
    }
    const hits = tree.elements.filter((e) => holds(renderLine(e), p.enabled!))
    return hits.length && hits.every((e) => !e.disabled) ? found(hits.map(renderLine), 'enabled') : null
  }
}

/** The element of the walk, from `raw` up to the window, that scrolls. */
function scrolls(tree: Tree, raw: number): number | null {
  for (let at = raw; at >= 0; at = tree.holders[at]!) if (tree.raw[at]!.takes.includes('scroll')) return at
  return null
}

function describe([window, index]: Target, tree: Tree, lines: readonly string[], limit: number, root: number | null = null): object {
  const name = appName(window.path)
  return {
    id: `${name}:${window.pid}:${window.id}`,
    app: describeApp(window),
    window: describeWindow(window, index),
    coordinateSpace: 'screen',
    treeText: treeText(name, window.pid, window.title, root, lines),
    elementCount: tree.elements.length,
    disabledElementIndexes: tree.elements.filter((e) => e.disabled).map((e) => e.index),
    truncation: { truncated: tree.truncated, maxNodes: limit, maxDepth: MAX_DEPTH, maxDepthReached: tree.depth_reached }
  }
}

/** Their names end with the time they were made. */
async function keepNewest(folder: string, count: number): Promise<void> {
  const time = (name: string): number => Number(/-(\d+)\.png$/.exec(name)?.[1] ?? 0)
  const old = (await fsp.readdir(folder)).sort((a, b) => time(b) - time(a)).slice(count)
  await Promise.all(old.map((name) => fsp.rm(path.join(folder, name), { force: true })))
}
