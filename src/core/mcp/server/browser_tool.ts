import { PATIENCE_MS, told, type Told } from '../../browser/told'
import type { Session } from './session'
import { choice, flag, Illustrated, integer, object, objects, type Param, rawText, required, text, tool, ToolError } from './tool'

/** What an action takes. `looks`: it changes nothing. */
interface Action {
  params: Record<string, Param<unknown>>
  looks?: true
}

const word = text('')
const OPTIONS = object('')
const target = { ref: word, selector: word, label: word }

const ACTIONS = {
  open: {
    params: {
      url: word, go: choice(['back', 'forward', 'reload', 'close'], ''), tab: word, device: choice(['full', 'tablet', 'phone'], ''), colors: choice(['system', 'light', 'dark'], '')
    }
  },
  snapshot: { params: { ...target, controls: flag('') }, looks: true },
  click: { params: { ...target, double: flag(''), right: flag(''), hover: flag('') } },
  type: { params: { ...target, text: required(rawText('')), append: flag(''), enter: flag('') } },
  press: { params: { ...target, key: required(word) } },
  scroll: { params: { ...target, to: choice(['up', 'down', 'top', 'bottom'], '') } },
  wait: { params: { text: word, gone: word, selector: word, url: word, timeout_ms: integer('') }, looks: true },
  screenshot: { params: { ...target, full: flag('') }, looks: true },
  console: { params: { all: flag(''), requests: flag(''), clear: flag('') }, looks: true },
  evaluate: { params: { code: required(word) } }
} satisfies Record<string, Action>

const NAMES = Object.keys(ACTIONS) as (keyof typeof ACTIONS)[]
const NAME = required(choice(NAMES, 'what to do'))
const WAIT_MS = 10_000
/** A page may load this long after a step. */
const STEP_MS = 5000
/** A picture of a page longer than this is too small to read in an answer; it is only a file. */
const TALLEST = 2000

/** The browser beside the session's task, as one tool: ten would cost every conversation their descriptions. The user watches, and may take it over. */
export const BROWSER_TOOL = tool({
  name: 'browser',
  description:
    'The browser beside your task, to check your own work; the user sees it. First `open`: without `url`, what your task serves. `snapshot` is the page as an outline whose [e12] name elements; cheaper than a `screenshot`. Every answer has what changed on the page. `console`: errors, warnings, failed requests.',
  params: {
    action: choice(NAMES, 'one action'),
    steps: objects('better: all you foresee, done until one fails: [{"action":"type","label":"Email","text":"a@b.c"},{"action":"screenshot"}]'),
    url: text('open: address, port or file of the task; wait: part of the address'),
    ref: text('the element, like e12'),
    selector: text('or by CSS'),
    label: text('or by its text'),
    text: rawText('type: what the field gets; wait: text that comes'),
    key: text('press: Enter, Escape, Ctrl+A…'),
    to: text('scroll: up, down, top, bottom'),
    code: text('evaluate: JavaScript; its value comes back'),
    options: object(
      'open: go (back, forward, reload, close), tab (new or id), device (full, tablet, phone), colors (system, light, dark); click: double, right, hover; type: append, enter; wait: gone (text), timeout_ms; snapshot: controls (only these); screenshot: full; console: all, requests, clear'
    )
  },
  read_only: false,
  in_plan: true,
  async run({ action, steps, ...rest }, session) {
    if (!steps) {
      const step = read({ action, ...rest }, session)
      return ask(session, `browser.${step.action}`, step, waitOf(step))
    }
    const more = ['action', ...Object.keys(rest)].filter((name) => ({ action, ...rest })[name as 'action'] !== null)
    if (more.length > 0) throw new ToolError(`\`${more.join('`, `')}\` belongs into the steps`)
    if (steps.length === 0) throw new ToolError('`steps` has no action')
    // All are read before the first is done.
    const all = steps.map((step, i) => {
      try {
        return read(step, session)
      } catch (e) {
        throw e instanceof ToolError ? new ToolError(`step ${i + 1}: ${e.message}`) : e
      }
    })
    return ask(session, 'browser.steps', { steps: all }, all.reduce((sum, step) => sum + STEP_MS + waitOf(step), 0))
  }
})

type Step = Record<string, unknown> & { action: string }

/** An action with what it takes, by the names the app has for it. */
function read({ action: name, options, ...rest }: Record<string, unknown>, session: Session): Step {
  const action = NAME.read(name, 'action')
  const { params, looks }: Action = ACTIONS[action]
  if (!looks && session.access === 'plan') throw new ToolError(`\`${action}\` is not available in Plan mode: this session may only look`)
  const given: Record<string, unknown> = { ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null)), ...OPTIONS.read(options, 'options') }
  const unknown = Object.keys(given).filter((name) => !(name in params))
  if (unknown.length > 0) throw new ToolError(`\`${action}\` takes no \`${unknown.join('`, `')}\`, only ${Object.keys(params).join(', ')}`)
  const { label, ...args } = Object.fromEntries(Object.entries(params).map(([name, param]) => [name, param.read(given[name], name)]))
  return { action, ...Object.fromEntries(Object.entries({ ...args, text_of: label }).filter(([, value]) => value !== false && value !== null && value !== undefined)) }
}

const waitOf = ({ action, timeout_ms }: Step): number => (action === 'wait' ? ((timeout_ms as number | undefined) ?? WAIT_MS) : 0)

/** What the browser answers, as text: a page's own words stand between marks. The pictures come with it. */
async function ask(session: Session, method: string, { action: _, ...args }: Record<string, unknown>, waits: number): Promise<Illustrated> {
  const answer = (await session.app(method, { ...args, session: session.run ?? '', folder: session.root }, PATIENCE_MS + waits)) as Told
  const text = told(answer)
  if (answer.stopped) throw new ToolError(text)
  return new Illustrated(text, [answer, ...(answer.steps ?? [])].flatMap(({ path, height = 0 }) => (path && height <= TALLEST ? [path] : [])))
}
