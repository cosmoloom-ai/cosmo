/** A window's accessibility tree as an agent reads it: one numbered line for each element that says something. */

/** An element as the system gives it, in the order of a walk that goes into each element's children first. */
export interface RawNode {
  depth: number
  /** How many children it has; those after the walk's end are missing. */
  children: number
  role: string
  name: string
  value: string
  disabled: boolean
  /** `Invoke`, `Toggle`, `Select`, `Expand`, `Collapse`, `ScrollToVisible`. */
  actions: string[]
  /** What can be written to it, and whether it scrolls. */
  takes: ('text' | 'number' | 'scroll')[]
  /** On the screen: left, top, right, bottom. */
  rect: [left: number, top: number, right: number, bottom: number]
}

/** An element that has a line. */
export interface Element extends RawNode {
  /** Its number in the text. */
  index: number
  /** Its place in the walk. */
  raw: number
  /** The element whose line it stands under. */
  parent: number | null
}

export interface Tree {
  elements: Element[]
  lines: string[]
  truncated: boolean
  depth_reached: boolean
  raw: readonly RawNode[]
  /** The place in the walk of what holds each of them; -1 for the window. */
  holders: number[]
}

export const MAX_DEPTH = 64

const NOISY = ['Invoke', 'ScrollToVisible', 'ShowMenu']
const CONTAINERS = new Set(['pane', 'group', 'custom', 'unknown'])
const LABELLED = new Set(['button', 'check box', 'combo box', 'heading', 'hyperlink', 'link', 'menu item', 'radio button', 'tab item'])
const TEXTS = new Set(['text', 'edit', 'document', 'scroll bar', 'progress bar'])

const clean = (text: string): string => text.trim().replace(/\s+/g, ' ')
const secondary = (actions: readonly string[]): string[] => actions.filter((action) => !NOISY.includes(action))

type Described = Pick<RawNode, 'role' | 'name' | 'value' | 'actions'>

/** A nameless container around at most one element says nothing: that element takes its place. */
export const isFolded = (e: Described, children: number): boolean =>
  children <= 1 && CONTAINERS.has(e.role.toLowerCase()) && !e.name.trim() && !e.value.trim() && !secondary(e.actions).length

/** What is inside a labelled control only repeats its label. */
export const hidesChildren = (e: Described): boolean => LABELLED.has(e.role.toLowerCase()) && !!(clean(e.name) || clean(e.value))

/** `12 button (disabled) Save, Value: x, Secondary Actions: Toggle`. */
export function renderLine(e: Described & { index: number; disabled: boolean }): string {
  const [name, value, actions] = [clean(e.name), clean(e.value), secondary(e.actions)]
  let line = `${e.index} ${e.role}${e.disabled ? ' (disabled)' : ''} ${name}`.trimEnd()
  if (value && value !== name) line += TEXTS.has(e.role.toLowerCase()) ? ` ${value}` : `, Value: ${value}`
  if (actions.length) line += `, Secondary Actions: ${actions.join(', ')}`
  return line
}

/** Number the elements of a walk, at most `limit` of them. */
export function buildTree(raw: readonly RawNode[], limit: number): Tree {
  const { holders, inside } = holdersOf(raw)
  const tree: Tree = { elements: [], lines: [], truncated: false, depth_reached: false, raw, holders }

  const visit = (at: number, depth: number, parent: number | null): void => {
    const node = raw[at]!
    if (isFolded(node, node.children)) return visitChildren(at, depth, parent)
    const element: Element = { ...node, index: tree.elements.length, raw: at, parent }
    tree.elements.push(element)
    tree.lines.push('\t'.repeat(depth) + renderLine(element))
    if (!hidesChildren(node)) visitChildren(at, depth + 1, element.index)
  }
  const visitChildren = (at: number, depth: number, parent: number | null): void => {
    const [found, all] = [inside[at]!, raw[at]!.children]
    for (let i = 0; i < all; i++) {
      if (tree.elements.length >= limit || depth > MAX_DEPTH || found[i] === undefined) {
        tree.truncated = true
        tree.depth_reached ||= depth > MAX_DEPTH
        tree.lines.push(`${'\t'.repeat(depth)}... ${all - i} more not shown (snapshot limit)`)
        return
      }
      visit(found[i]!, depth, parent)
    }
  }
  if (raw.length) visit(0, 0, null)
  return tree
}

/** What holds each element of a walk, and what each one holds. */
function holdersOf(raw: readonly RawNode[]): { holders: number[]; inside: number[][] } {
  const inside: number[][] = raw.map(() => [])
  const path: number[] = []
  const holders = raw.map(({ depth }, at) => {
    path.length = depth
    const holder = path[depth - 1] ?? -1
    inside[holder]?.push(at)
    path[depth] = at
    return holder
  })
  return { holders, inside }
}

/** The lines of an element and what stands under it. */
export function subtree(tree: Tree, root: number): string[] {
  const under = new Set([root])
  for (const { index, parent } of tree.elements) if (parent !== null && under.has(parent)) under.add(index)
  return tree.lines.filter((line) => under.has(lineIndex(line) ?? -1))
}

export function lineIndex(line: string): number | null {
  const found = /^\t*(\d+) /.exec(line)
  return found && Number(found[1])
}

/** What changed: `~` changed, `+` new, `-` gone lines, by their numbers. */
export function diffLines(before: readonly string[], after: readonly string[]): string[] {
  const byIndex = (lines: readonly string[]): Map<number, string> => 
    new Map(lines.flatMap((line) => (lineIndex(line) === null ? [] : [[lineIndex(line)!, line] as const])))
  const [old, now] = [byIndex(before), byIndex(after)]
  const say = (sign: string, line: string): string => `${sign} ${line.trimStart()}`
  const changed = [...now].flatMap(([index, line]) => (!old.has(index) ? say('+', line) : old.get(index) !== line ? say('~', line) : []))
  return [...changed, ...[...old].filter(([index]) => !now.has(index)).map(([, line]) => say('-', line))]
}

/** The lines that hold `query`, in any case, each with the lines it stands under. */
export function queryLines(lines: readonly string[], query: string): string[] {
  const wanted = query.toLowerCase()
  const depthOf = (line: string): number => /^\t*/.exec(line)![0].length
  const keep = new Set<number>()
  /** The last line seen at each depth. */
  const path: number[] = []
  lines.forEach((line, at) => {
    path.length = depthOf(line)
    if (line.toLowerCase().includes(wanted)) for (const above of [...path, at]) keep.add(above)
    path.push(at)
  })
  return lines.filter((_, at) => keep.has(at))
}

/** The lines of a window with their heading. */
export function treeText(app: string, pid: number, title: string, root: number | null, lines: readonly string[]): string {
  const head = [`App=${app} (pid ${pid})`, `Window: "${title.replace(/[\r\n]/g, ' ')}", App: ${app}.`]
  if (root !== null) head.push(`Showing element ${root} and its descendants.`)
  return [...head, '', ...lines].join('\n')
}
