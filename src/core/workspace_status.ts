import path from 'node:path'
import { AppConfig } from './config'
import { readJson, updateJson } from './store'
import { fields, list, num, str } from './util/fields'
import { BUILT_IN, COLORS, ICONS, type StatusDef } from './workspace_lanes'

export * from './workspace_lanes'

const LABEL_LENGTH = 40

/** The board's own settings; they are kept per computer. */
export interface Board {
  statuses: StatusDef[]
  /** Pixels. */
  column_width: number
}

const WIDTH = { usual: 300, least: 240, most: 480 }
const settingsFile = (): string => path.join(AppConfig.dir(), 'workspace-board.json')

export const Board = {
  /** Repairs what it reads: every lane gets a name, an id of its own, and a colour and icon that exist. */
  from(raw: unknown): Board {
    const f = fields(raw)
    const width = Math.round(num(f.column_width, WIDTH.usual))
    return { statuses: normalize(list(f.statuses, fields)), column_width: Math.min(Math.max(width, WIDTH.least), WIDTH.most) }
  },

  load: (): Board => readJson(settingsFile(), Board.from),

  /** Change the board as it is on disk now; returns it. */
  update: (change: (board: Board) => void): Board =>
    updateJson(settingsFile(), Board.from, (board) => {
      change(board)
      return Object.assign(board, Board.from(board))
    }),

  /** A new lane at the end; one more of the same name gets a number. Returns its id. */
  add({ statuses }: Board, label: string): string {
    const name = numbered(tidy(label) || 'Status', ' ', (candidate) => statuses.every((lane) => lane.label !== candidate))
    const lane = { id: freeId(name, statuses), label: name, color: COLORS[statuses.length % COLORS.length]!, icon: 'dot' }
    statuses.push(lane)
    return lane.id
  },

  /** Remove a lane, but never the last one; false when nothing went. */
  remove({ statuses }: Board, id: string): boolean {
    const at = statuses.findIndex((lane) => lane.id === id)
    if (at < 0 || statuses.length === 1) return false
    statuses.splice(at, 1)
    return true
  },

  /** Put a lane at place `to`. */
  move({ statuses }: Board, id: string, to: number): void {
    const at = statuses.findIndex((lane) => lane.id === id)
    if (at >= 0) statuses.splice(Math.max(to, 0), 0, ...statuses.splice(at, 1))
  },

  /** Change a lane's name, colour or icon. A blank name, or a colour or icon that does not exist, leaves the old one. */
  edit({ statuses }: Board, id: string, { label, color, icon }: Partial<Omit<StatusDef, 'id'>>): void {
    const lane = statuses.find((l) => l.id === id)
    if (!lane) return
    if (label && tidy(label)) lane.label = tidy(label)
    if (isOne(COLORS, color)) lane.color = color
    if (isOne(ICONS, icon)) lane.icon = icon
  }
}

function normalize(saved: readonly Record<string, unknown>[]): StatusDef[] {
  const lanes: StatusDef[] = []
  for (const raw of saved) {
    const label = tidy(str(raw.label, '')) || `Status ${lanes.length + 1}`
    const wanted = idFrom(str(raw.id, '').trim() || label)
    const id = lanes.some((lane) => lane.id === wanted) ? freeId(label, lanes) : wanted
    const usual = BUILT_IN.find((lane) => lane.id === id) ?? { color: COLORS[lanes.length % COLORS.length]!, icon: 'dot' }
    lanes.push({ id, label, color: isOne(COLORS, raw.color) ? raw.color : usual.color, icon: isOne(ICONS, raw.icon) ? raw.icon : usual.icon })
  }
  return lanes.length > 0 ? lanes : BUILT_IN.map((lane) => ({ ...lane }))
}

const isOne = (names: readonly string[], name: unknown): name is string => names.includes(name as string)
const tidy = (label: string): string => [...label.trim().replace(/\s+/g, ' ')].slice(0, LABEL_LENGTH).join('').trimEnd()
const idFrom = (text: string): string => text.toLowerCase().replace(/[^a-z\d]+/g, '-').replace(/^-|-$/g, '') || 'status'
const freeId = (label: string, lanes: readonly StatusDef[]): string => numbered(idFrom(label), '-', (id) => lanes.every((lane) => lane.id !== id))

/** `name`, or the first of `name 2`, `name 3`… that is free. */
function numbered(name: string, separator: string, isFree: (candidate: string) => boolean): string {
  let candidate = name
  for (let n = 2; !isFree(candidate); n++) candidate = `${name}${separator}${n}`
  return candidate
}
