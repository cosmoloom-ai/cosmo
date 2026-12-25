/**
 * Drawn size of every node type, and the wrapped text of a card that both its size and its drawing use, so boxes grow with their
 * descriptions instead of overlapping.
 */

import { ownSize } from './contents'
import { BODY, BODY_LH, CODE, PAD, SUB, SUB_LH, TITLE, TITLE_LH } from './fonts'
import { isContainer } from './graph'
import { pinBox } from './hw'
import { memberText } from './members'
import type { Node, Size } from './model'
import { paramsText } from './nn'
import { insetsOf, isExact, lookOf, wordsOf } from './shapes'
import { truncate, width, wrap } from './text'

export * from './fonts'

/** Room between a frame and its members: sides and bottom, and the top with its title. */
export const FRAME_PAD = 28
export const FRAME_TOP = 40

interface FrameLook {
  side: number
  top: number
  /** With nothing in it. */
  empty: Size
}
const FRAME: FrameLook = { side: FRAME_PAD, top: FRAME_TOP, empty: { w: 420, h: 260 } }
const BOARD: FrameLook = { side: 14, top: 40, empty: { w: 248, h: 160 } }
const FRAME_LOOKS: Record<string, FrameLook> = {
  column: BOARD, section: BOARD, activity: BOARD, lane: { side: 24, top: 36, empty: { w: 900, h: 150 } }, rack: { side: 34, top: 40, empty: { w: 368, h: 240 } },
  room: { side: 5, top: 5, empty: { w: 250, h: 200 } }, 'browser-window': { side: 1, top: 40, empty: { w: 720, h: 460 } }, 'phone-screen': { side: 8, top: 34, empty: { w: 290, h: 560 } }, panel: { side: 10, top: 10, empty: { w: 240, h: 140 } },
}
/** The room a frame keeps around its members. */
export const frameLook = (type: string): FrameLook => FRAME_LOOKS[type] ?? FRAME
export const LAYER_W = 240
/** Where a person's card starts below the head. */
export const PERSON_HEAD = 30

/** Height of the logo row of a card, and of the badges at the bottom of any box. */
export const GLYPH_H = 34
export const BADGE_H = 24

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))
const isBlank = (s: string | null | undefined): boolean => !s?.trim()

const hasBadges = (n: Node): boolean => !!(n.data.security?.length || n.data.standards?.length || n.data.code?.length)
const hasGlyph = (n: Node): boolean => n.data.provider != null || n.data.tech != null || n.data.mlRole != null || lookOf(n.type)?.glyph === true
const badgesHeight = (n: Node): number => (hasBadges(n) ? BADGE_H : 0)

/** The drawing a free canvas's shape borrows: a rounded box is drawn as a state, an ellipse as a use case, a diamond as a decision. */
const BORROWED: Record<string, string> = { rounded: 'state', ellipse: 'usecase', diamond: 'decision' }
export const shapeOf = (nodeType: string): string => BORROWED[nodeType] ?? nodeType

// ---- cards -----------------------------------------------------------------

/** The texts of a card, wrapped to its width. */
export interface CardText {
  title: string[]
  sub: string | null
  body: string[]
  glyph: boolean
  badges: boolean
}

/** Types that say what they are even without a technology. */
const NAMED_TYPES = new Set(['system', 'container', 'component', 'external-system', 'database', 'queue', 'service', 'node', 'artifact', 'client'])

/** Card text of a box `w` wide; `typeName` is the type as the user reads it. */
export function cardText(n: Node, w: number, typeName: string): CardText {
  const inner = w - 2 * PAD
  const { technology, responsibilities, service, value } = n.data
  const look = lookOf(n.type)
  // Beside its icon a device says what it is; what it is made of says more.
  const facts = [service || technology, look?.form && value].filter(Boolean).join(' · ')
  const sub = facts ? (look?.form || service ? facts : `${typeName} · ${facts}`) : NAMED_TYPES.has(n.type) || look?.named ? typeName : null
  return {
    title: wrap(n.label, TITLE, inner, 2),
    sub: sub && truncate(sub, SUB, inner),
    body: [
      ...(isBlank(n.description) ? [] : wrap(n.description!.trim(), BODY, inner, 4)),
      ...(responsibilities ?? []).slice(0, 4).flatMap((r) => wrap(`· ${r}`, BODY, inner, 2)),
    ],
    glyph: hasGlyph(n),
    badges: hasBadges(n),
  }
}

export const cardHeight = (t: CardText): number =>
  2 * PAD +
  t.title.length * TITLE_LH +
  (t.sub ? SUB_LH + 2 : 0) +
  (t.body.length ? 6 + t.body.length * BODY_LH : 0) +
  (t.glyph ? GLYPH_H : 0) +
  (t.badges ? BADGE_H : 0)

/** A card at least `min` high (its height does not depend on the language of the type name). */
const card = (n: Node, w: number, min: number): number => Math.round(Math.max(min, cardHeight(cardText(n, w, n.type))))

// ---- sizes -----------------------------------------------------------------

/** Width a box needs for its title and its widest row. */
const fitWidth = (n: Node, rows: string[], min: number, max: number): number =>
  Math.round(clamp(Math.max(width(n.label, { size: TITLE.size }), ...rows.map((r) => width(r, CODE))) + 2 * PAD + 8, min, max))

const labelLines = (n: Node, w: number, max: number): number => wrap(n.label, TITLE, w, max).length

function classSize(n: Node): Size {
  const { attributes, methods, values, stereotype } = n.data
  const isEnum = n.type === 'enum'
  const rows = isEnum ? (values ?? []) : [...(attributes ?? []).map((m) => memberText(m, false)), ...(methods ?? []).map((m) => memberText(m, true))]
  const count = isEnum ? rows.length : Math.max(1, attributes?.length ?? 0) + Math.max(1, methods?.length ?? 0)
  const head = 32 + (n.type !== 'class' || stereotype != null ? 13 : 0)
  return { w: fitWidth(n, rows, 200, 340), h: head + count * 18 + (isEnum ? 8 : 16) + badgesHeight(n) }
}

const columnText = (c: { name: string; type: string }): string => `PK ${c.name} ${c.type}`

/** Is a screen drawn as a phone? One without a platform is. */
export const isMobile = (platform: string | null | undefined): boolean => platform !== 'web' && platform !== 'desktop'

export const hasLayerFooter = (n: Node): boolean => n.data.outShape !== undefined || n.data.paramCount !== undefined

/** Header, up to two lines of parameters, the shape / count footer and the badges. */
function layerHeight(n: Node): number {
  const params = paramsText(n.data.params, 6)
  const lines = params ? wrap(params, CODE, LAYER_W - 20, 2).length : 0
  return 32 + (lines ? 8 + 16 * lines : 0) + (hasLayerFooter(n) ? 22 : 0) + badgesHeight(n)
}

/** The text of a sticky note. */
export const noteText = (n: Node): string => (n.description ? `${n.label}\n${n.description}` : n.label)

const NODE_SIZE: Record<string, (n: Node) => Size> = {
  text: (n) => ({ w: clamp(width(n.label, TITLE) + 16, 60, 256), h: 8 + TITLE_LH * labelLines(n, 240, 4) }),
  class: classSize,
  interface: classSize,
  enum: classSize,
  entity: (n) => {
    const columns = n.data.columns ?? []
    return { w: fitWidth(n, columns.map(columnText), 220, 360), h: 40 + 20 * Math.max(1, columns.length) + badgesHeight(n) }
  },
  screen: (n) => ({ w: isMobile(n.data.platform) ? 200 : 260, h: 68 + 26 * Math.max(1, n.data.elements?.length ?? 0) }),
  initial: () => ({ w: 28, h: 28 }),
  final: () => ({ w: 28, h: 28 }),
  fork: () => ({ w: 160, h: 8 }),
  join: () => ({ w: 160, h: 8 }),
  merge: () => ({ w: 40, h: 40 }),
  usecase: (n) => ({ w: 200, h: Math.max(64, 44 + 16 * labelLines(n, 150, 3)) }),
  choice: () => ({ w: 150, h: 84 }),
  decision: () => ({ w: 150, h: 84 }),
  start: (n) => ({ w: clamp(width(n.label, TITLE) + 40, 140, 260), h: 40 }),
  end: (n) => ({ w: clamp(width(n.label, TITLE) + 40, 140, 260), h: 40 }),
  person: (n) => ({ w: 200, h: card(n, 200, 70) + PERSON_HEAD }),
  actor: (n) => ({ w: clamp(width(n.label, TITLE) + 16, 90, 200), h: 92 }),
  state: (n) => {
    const actions = [n.data.entry, n.data.exit].filter((a) => a != null).length
    return { w: 200, h: Math.max(56, 24 + TITLE_LH * labelLines(n, 180, 3) + (actions ? 10 + 16 * actions : 0)) }
  },
  note: (n) => ({ w: 200, h: Math.max(56, 26 + BODY_LH * wrap(noteText(n), BODY, 170, 12).length) }),
  package: (n) => ({ w: 210, h: 62 + 18 * Math.min(8, n.data.elements?.length ?? 0) }),
  process: () => ({ w: 150, h: 150 }),
  datastore: () => ({ w: 220, h: 52 }),
  'external-entity': () => ({ w: 180, h: 76 }),
  'api-gateway': () => ({ w: 220, h: 76 }),
  broker: (n) => {
    const topics = n.data.elements?.length ?? 0
    return { w: 240, h: card(n, 240, 80) + (topics ? 8 + 22 * Math.ceil(topics / 3) : 0) }
  },
  database: (n) => ({ w: 220, h: card(n, 220, 80) + 22 }),
  queue: (n) => ({ w: 230, h: card(n, 200, 64) }),
  node: (n) => ({ w: 230, h: card(n, 220, 90) + 10 }),
  client: (n) => ({ w: 200, h: card(n, 200, 84) }),
  layer: (n) => ({ w: LAYER_W, h: layerHeight(n) }),
  block: (n) => ({ w: LAYER_W, h: layerHeight(n) }),
  part: pinBox,
  ip: pinBox,
}

/** A box with an outline of its own around the words of a card. */
function formSize(n: Node): Size {
  const look = lookOf(n.type)
  const w = look?.w === undefined ? 220 : typeof look.w === 'number' ? look.w : clamp(Math.ceil(width(n.label, TITLE)) + 2 * (PAD + insetsOf(look.form, 0).side) + 4, ...look.w)
  const { side, top, bottom } = insetsOf(look?.form, w)
  return { w, h: Math.round(Math.max(look?.h ?? 84, cardHeight(cardText(wordsOf(n), w - 2 * side, n.type)) + top + bottom)) }
}

/** Drawn size of a node in diagram units. */
export function nodeSize(n: Node): Size {
  if (isContainer(n)) return n.data.size ?? frameLook(n.type).empty
  if (isExact(n.type) && n.data.size) return { w: Math.max(4, n.data.size.w), h: Math.max(4, n.data.size.h) }
  const { w, h } = NODE_SIZE[shapeOf(n.type)]?.(n) ?? ownSize(n) ?? formSize(n)
  const own = isResizable(n) ? n.data.size : null
  return own ? { w: Math.max(w, own.w), h: Math.max(h, own.h) } : { w, h }
}

/** The plain shapes of a free canvas. They hold their words whatever size they are given. */
const FREE_SHAPES = new Set(['box', 'rounded', 'ellipse', 'diamond', 'hexagon', 'triangle', 'parallelogram', 'cloud', 'document', 'note', 'interconnect', 'figure', 'chevron', 'ribbon'])

/** Whether the user sets its size: frames and plain shapes. Every other box is as large as what is in it. */
export const isResizable = (n: Node): boolean => isContainer(n) || FREE_SHAPES.has(n.type) || isExact(n.type)

/** Data a new node of its type starts with. */
export function seedData(n: Node): void {
  const d = n.data
  if (isContainer(n)) d.contains = []
  switch (n.type) {
    case 'screen':
      d.elements = []
      break
    case 'entity':
      d.columns = [{ name: 'id', type: 'uuid', pk: true }]
      break
    case 'packet':
      d.fields = ['uint32 no little "number of the message"', 'int8 control - "what to do"']
      break
    case 'instruction':
      Object.assign(d, { cycle: 1, stages: ['IF', 'ID', 'EX', 'MEM', 'WB'] })
      break
    case 'figure':
      d.value = '42 %'
      break
    case 'part':
      d.part = 'other'
      d.partNumber = null
      d.pins = []
      break
    case 'ip':
      d.ipType = 'module'
      d.ports = []
      break
    case 'layer':
      d.layer = 'Linear'
  }
}
