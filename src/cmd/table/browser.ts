import { command, MANY, type Section } from '../command'

const browser = () => import('../browser')

/** What an element is named by, besides its reference. */
const on = { ref: 'text', selector: 'text', text: 'text' } as const
const ON = '<ref> | --selector CSS | --text TEXT'

export const BROWSER: Section = {
  title: 'BROWSER (the one beside your task: the user sees what you do in it)',
  groups: [
    {
      name: 'browser',
      commands: [
        command({
          name: 'open',
          usage: '[url|port|file] [--device full|tablet|phone] [--colors system|light|dark] [--tab new|ID]',
          about: 'a page; without an address the one your task serves',
          takes: [0, 1],
          flags: { device: 'text', colors: 'text', tab: 'text' },
          run: async (c, { words: [url = null], device, colors, tab }) => (await browser()).browser(c, 'open', { url, device, colors, tab })
        }),
        ...(['back', 'forward', 'reload'] as const).map((go) => command({ name: go, run: async (c) => (await browser()).browser(c, 'open', { go }) })),
        command({
          name: 'close',
          usage: '[<tab>]',
          about: 'the tab on screen, or the one of this id',
          takes: [0, 1],
          run: async (c, { words: [tab = null] }) => (await browser()).browser(c, 'open', { go: 'close', tab })
        }),
        command({
          name: 'snapshot',
          usage: '[<ref> | --selector CSS] [--controls]',
          about: 'the page as an outline; [e12] names an element for the other commands',
          takes: [0, 1],
          flags: { ...on, controls: 'switch' },
          run: async (c, { controls, ...a }) => (await browser()).about(c, 'snapshot', a, { controls })
        }),
        command({
          name: 'click',
          usage: `${ON} [--double] [--right] [--hover]`,
          takes: [0, 1],
          flags: { ...on, double: 'switch', right: 'switch', hover: 'switch' },
          run: async (c, { double, right, hover, ...a }) => (await browser()).about(c, 'click', a, { double, right, hover })
        }),
        command({
          name: 'type',
          usage: '[<ref> | --selector CSS] <text…> | --stdin [--append] [--enter]',
          about: 'replace the text of a field, or choose in a list',
          takes: [0, MANY],
          flags: { ...on, append: 'switch', enter: 'switch', stdin: 'switch' },
          run: async (c, a) => (await browser()).type(c, a)
        }),
        command({
          name: 'press',
          usage: '<key> [--ref REF]',
          about: 'Enter, Escape, ArrowDown, Ctrl+A…',
          takes: 1,
          flags: on,
          run: async (c, { words: [key], ref, selector, text }) => (await browser()).browser(c, 'press', { key, ref, selector, text_of: text })
        }),
        command({ name: 'scroll', usage: '[<ref>] [up|down|top|bottom]', takes: [0, 2], flags: on, run: async (c, a) => (await browser()).scroll(c, a) }),
        command({
          name: 'wait',
          usage: '<text…> | --gone TEXT | --selector CSS | --url PART [--timeout MS]',
          about: 'until the page shows it',
          takes: [0, MANY],
          flags: { gone: 'text', selector: 'text', url: 'text', timeout: 'count' },
          run: async (c, a) => (await browser()).wait(c, a)
        }),
        command({
          name: 'screenshot',
          usage: '[<ref> | --selector CSS] [--full] [--path FILE]',
          about: 'prints where the picture is',
          takes: [0, 1],
          flags: { ...on, full: 'switch', path: 'text' },
          run: async (c, { full, path, ...a }) => (await browser()).about(c, 'screenshot', a, { full, path })
        }),
        command({
          name: 'console',
          usage: '[--all | --requests] [--clear]',
          about: 'errors, warnings and failed requests; or what the scripts asked for',
          flags: { all: 'switch', requests: 'switch', clear: 'switch' },
          run: async (c, { all, requests, clear }) => (await browser()).browser(c, 'console', { all, requests, clear })
        }),
        command({ name: 'evaluate|eval', usage: '<javascript…> | --stdin', takes: [0, MANY], flags: { stdin: 'switch' }, run: async (c, a) => (await browser()).evaluate(c, a) })
      ]
    }
  ]
}
