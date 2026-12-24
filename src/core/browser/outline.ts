/** A page as an agent reads it: its accessibility tree as an indented list, with a reference for all that can be used. */

/** A node of Chromium's accessibility tree, as far as it is used. */
export interface AxNode {
  nodeId: string
  parentId?: string
  ignored?: boolean
  role?: { value?: unknown }
  name?: { value?: unknown }
  value?: { value?: unknown }
  properties?: { name: string; value: { value?: unknown } }[]
  childIds?: string[]
  backendDOMNodeId?: number
}

const USABLE = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'tab', 'treeitem', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'disclosuretriangle', 'colorwell', 'date', 'inputtime', 'popupbutton', 'menulistpopup', 'menulistoption'
])
/** Boxes that say nothing themselves: what is in them moves up. */
const PLAIN = new Set(['none', 'generic', 'presentation', 'rootwebarea', 'webarea', 'ignored', 'group', 'section', 'div', 'labeltext', 'legend', 'menulistpopup', 'listmarker'])
const SKIPPED = new Set(['inlinetextbox', 'linebreak'])
/** What stands between the things that can be used and says where one is. */
const SIGNS = new Set(['heading', 'dialog', 'alertdialog', 'alert', 'status', 'form', 'navigation', 'main', 'table'])
const STATES = ['disabled', 'checked', 'pressed', 'expanded', 'selected', 'required', 'readonly', 'focused', 'modal'] as const
/** A name longer than this is cut: it is text to read, not to find something by. */
const LONGEST = 300

const words = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim()
const short = (text: string): string => (text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text)

interface Options {
  /** The reference of a node, the same one whenever the page is read again. */
  ref(node: number): string
  /** Addresses of this site are written without it. */
  site: string
  /** Only this node and what is in it. */
  within?: number
  /** Only what can be used, and the headings between. */
  controls?: boolean
  /** The most characters. */
  most: number
}

export interface Outline {
  text: string
  /** Lines that were left out at the end. */
  left: number
  /** All of them. */
  lines: string[]
}

/** `trees`: the page, then the pages in its frames. */
export function outline(trees: readonly (readonly AxNode[])[], { ref, site, within, controls = false, most }: Options): Outline {
  const lines: string[] = []
  for (const nodes of trees) {
    const byId = new Map(nodes.map((node) => [node.nodeId, node]))
    const start = within === undefined ? nodes.find(({ parentId }) => !parentId) : nodes.find(({ backendDOMNodeId }) => backendDOMNodeId === within)
    if (!start) continue
    const walk = (node: AxNode, depth: number, above: string): void => {
      const role = words(node.role?.value).toLowerCase()
      if (SKIPPED.has(role)) return
      const name = short(words(node.name?.value))
      let next = depth
      if (!node.ignored && role === 'statictext') {
        // The words of a button are its name already.
        if (name && !controls && !above.includes(name)) lines.push(`${'  '.repeat(depth)}- ${name}`)
        return
      }
      const isPlain = node.ignored || (PLAIN.has(role) && !(role === 'group' && name))
      const shown = isPlain ? null : line(node, role, name)
      if (shown !== null && (!controls || SIGNS.has(role) || shown.includes(' ['))) {
        lines.push('  '.repeat(depth) + shown)
        next++
      }
      for (const id of node.childIds ?? []) {
        const child = byId.get(id)
        if (child) walk(child, next, isPlain ? above : name)
      }
    }
    walk(start, 0, '')
  }

  function line(node: AxNode, role: string, name: string): string {
    const properties = new Map((node.properties ?? []).map(({ name: key, value }) => [key, value.value]))
    const said = [`- ${role}`]
    if (name) said.push(JSON.stringify(name))
    if (node.backendDOMNodeId !== undefined && (USABLE.has(role) || (properties.get('focusable') === true && role !== 'document'))) said.push(`[${ref(node.backendDOMNodeId)}]`)
    if (role === 'heading' && properties.has('level')) said.push(`level ${String(properties.get('level'))}`)
    for (const state of STATES) {
      const value = properties.get(state)
      if (value === undefined || value === false || value === 'false') continue
      said.push(value === true || value === 'true' ? state : `${state}=${String(value)}`)
    }
    if (properties.get('expanded') === false) said.push('collapsed')
    const value = short(words(node.value?.value))
    if (value && value !== name) said.push(`= ${JSON.stringify(value)}`)
    const url = words(properties.get('url'))
    if (role === 'link' && url) said.push(`→ ${short(url.startsWith(`${site}/`) ? url.slice(site.length) : url)}`)
    return said.join(' ')
  }

  return { ...upTo(lines, most), lines }
}

/** As many lines as fit into `most` characters. */
export function upTo(lines: readonly string[], most: number): { text: string; left: number } {
  let length = 0
  let shown = 0
  while (shown < lines.length && (length += lines[shown]!.length + 1) <= most) shown++
  return { text: lines.slice(0, shown).join('\n'), left: lines.length - shown }
}

/** Who has the keyboard is no news to the one that just pressed something. */
const plain = (line: string): string => line.trim().replace(/ focused\b/, '')

/** The lines that are new in a page, after `+`, and those that are gone, after `-`. */
export function changes(before: readonly string[], after: readonly string[]): string[] {
  const missing = (from: readonly string[], than: readonly string[]): string[] => {
    const left = new Map<string, number>()
    for (const line of than) left.set(plain(line), (left.get(plain(line)) ?? 0) + 1)
    return from.map(plain).filter((line) => {
      const count = left.get(line) ?? 0
      if (count > 0) left.set(line, count - 1)
      return count === 0
    })
  }
  return [...missing(after, before).map((line) => `+ ${line.replace(/^- /, '')}`), ...missing(before, after).map((line) => `- ${line.replace(/^- /, '')}`)]
}

/** The references of one page: `e1`, `e2`… A node keeps its own for as long as the page is there. */
export class Refs {
  /** Counts the pages: what was read of the one before says nothing about this one. */
  page = 0
  private readonly byNode = new Map<number, string>()
  private readonly byRef = new Map<string, number>()

  of(node: number): string {
    let ref = this.byNode.get(node)
    if (!ref) {
      ref = `e${this.byNode.size + 1}`
      this.byNode.set(node, ref)
      this.byRef.set(ref, node)
    }
    return ref
  }

  node(ref: string): number | null {
    return this.byRef.get(ref.trim().replace(/^[@[]+|\]$/g, '')) ?? null
  }

  clear(): void {
    this.page++
    this.byNode.clear()
    this.byRef.clear()
  }
}
