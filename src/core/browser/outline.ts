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
  /** The most characters. */
  most: number
}

export interface Outline {
  text: string
  /** Lines that were left out at the end. */
  left: number
}

/** `trees`: the page, then the pages in its frames. */
export function outline(trees: readonly (readonly AxNode[])[], { ref, site, within, most }: Options): Outline {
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
        if (name && !above.includes(name)) lines.push(`${'  '.repeat(depth)}- ${name}`)
        return
      }
      const isPlain = node.ignored || (PLAIN.has(role) && !(role === 'group' && name))
      if (!isPlain) {
        lines.push('  '.repeat(depth) + line(node, role, name))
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

  let length = 0
  let shown = 0
  while (shown < lines.length && (length += lines[shown]!.length + 1) <= most) shown++
  return { text: lines.slice(0, shown).join('\n'), left: lines.length - shown }
}

/** The references of one page: `e1`, `e2`… A node keeps its own for as long as the page is there. */
export class Refs {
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
    this.byNode.clear()
    this.byRef.clear()
  }
}
