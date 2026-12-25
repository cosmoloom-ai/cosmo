import type { Method } from '../control'

type Param = Method['params'][number]

const session: Param = ['session', 'string', false, 'the session that asks; without it the caller only looks']
const target: Param[] = [
  ['ref', 'string', false, 'the element: a reference of the snapshot (e12)'],
  ['selector', 'string', false, '… or a CSS selector'],
  ['text_of', 'string', false, '… or a text it shows']
]
const PAGE = 'url, title, new_errors, errors, dialog, tabs'

/** `cosmo browser …`: the browser beside a task. An agent reaches the one of its own worktree only. */
export const BROWSER_METHODS: readonly Method[] = [
  {
    name: 'browser.open',
    summary: "Open an address in the task's browser; without one, the page the task serves.",
    params: [
      ['url', 'string', false, 'address, port, or a file of the task'], ['go', 'string', false, 'back | forward | reload | close (a tab: the one on screen, or `tab`)'], ['tab', 'string', false, 'new, or the id of a tab'],
      ['device', 'string', false, 'full | tablet | phone'], ['colors', 'string', false, 'system | light | dark'], session
    ],
    returns: `{${PAGE}}`
  },
  { name: 'browser.snapshot', summary: 'The page as an outline with references.', params: [...target, ['controls', 'boolean', false, 'only what can be used'], session], returns: `{page, left_out, ${PAGE}}` },
  {
    name: 'browser.click',
    summary: 'Click an element.',
    params: [...target, ['double', 'boolean', false, 'twice'], ['right', 'boolean', false, 'the right button'], ['hover', 'boolean', false, 'only point at it'], session],
    returns: `{clicked, changed, ${PAGE}}`
  },
  {
    name: 'browser.type',
    summary: 'Replace the text of a field (the focused one, if none is named), or choose in a list.',
    params: [['text', 'string', true, 'the text'], ...target, ['append', 'boolean', false, 'keep what is there'], ['enter', 'boolean', false, 'press Enter after'], session],
    returns: `{typed_into, changed, ${PAGE}}`
  },
  { name: 'browser.press', summary: 'Press a key.', params: [['key', 'string', true, 'Enter, Escape, ArrowDown, Ctrl+A…'], ...target, session], returns: `{pressed, changed, ${PAGE}}` },
  { name: 'browser.scroll', summary: 'Scroll the page, a box in it, or to an element.', params: [['to', 'string', false, 'up | down | top | bottom'], ...target, session], returns: `{scrolled_to, ${PAGE}}` },
  {
    name: 'browser.wait',
    summary: 'Wait until the page shows something. Ends early when a request to change something was refused and nothing moves any more.',
    params: [
      ['text', 'string', false, 'this text is there'], ['gone', 'string', false, 'this text is gone'], ['selector', 'string', false, 'an element matches'], ['url', 'string', false, 'the address has this in it'],
      ['timeout_ms', 'integer', false, 'at most 120000 (default 10000)'], session
    ],
    returns: `{waited_ms, changed, ${PAGE}}`
  },
  {
    name: 'browser.screenshot',
    summary: 'A picture of the page, or of an element, as a file.',
    params: [...target, ['full', 'boolean', false, 'the whole page'], ['path', 'string', false, 'where to save it, in the folder of the task'], session],
    returns: `{path, width, height, ${PAGE}}`
  },
  {
    name: 'browser.console',
    summary: 'Errors, warnings and failed requests of the page.',
    params: [['all', 'boolean', false, 'other messages too'], ['requests', 'boolean', false, 'what its scripts asked for instead'], ['clear', 'boolean', false, 'forget them after'], session],
    returns: `{page, ${PAGE}}`
  },
  {
    name: 'browser.steps',
    summary: 'Several of these, one after the other; the first that does not go ends them.',
    params: [['steps', 'array', true, '{action, …what it takes}: action is the name of one of these methods without `browser.`'], session],
    returns: `{steps: [{action, …what it answers}], stopped: {action, why, left}, changed, ${PAGE}}`
  },
  { name: 'browser.evaluate', summary: 'Run JavaScript in the page.', params: [['code', 'string', true, 'an expression; a promise is waited for'], session], returns: `{page, ${PAGE}}` }
]
