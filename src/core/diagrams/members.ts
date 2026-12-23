/** The one-line text forms of class members and table columns, as the inspector edits them and the boxes show them. */

import type { Column, Member } from './model'

const lines = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean)

/** `+ static name: type` for an attribute, `+ name(params): returns` for a method. */
export function memberText(m: Member, method: boolean): string {
  const before = `${m.visibility ? `${m.visibility} ` : ''}${m.static ? 'static ' : ''}${m.abstract ? 'abstract ' : ''}${m.name}`
  if (method) return `${before}(${m.params ?? ''})${m.returns ? `: ${m.returns}` : ''}`
  return `${before}${m.type ? `: ${m.type}` : ''}`
}

/** One member per line. */
export const membersToText = (members: readonly Member[], methods: boolean): string => members.map((m) => memberText(m, methods)).join('\n')

const MODIFIERS = /^([+\-#~])?\s*((?:(?:static|abstract)\s+)*)(.*)$/
/** `name(params): returns`; the parenthesis comes before any colon (`price: decimal(10,2)` is an attribute). */
const CALL = /^([^:(]*)\((.*)\)\s*:?\s*([^)]*)$/

function parseMember(line: string, method: boolean): Member {
  const [, visibility, modifiers = '', rest = ''] = MODIFIERS.exec(line)!
  const member: Member = { name: '' }
  const call = CALL.exec(rest)
  if (call) {
    member.name = call[1]!.trim()
    if (call[2]!.trim()) member.params = call[2]!.trim()
    if (call[3]!.trim()) member.returns = call[3]!.trim()
  } else {
    const colon = rest.indexOf(':')
    const type = colon < 0 ? '' : rest.slice(colon + 1).trim()
    member.name = (colon < 0 ? rest.replace(/[()]/g, '') : rest.slice(0, colon)).trim()
    if (type) member[method ? 'returns' : 'type'] = type
  }
  if (visibility) member.visibility = visibility
  if (modifiers.includes('static')) member.static = true
  if (modifiers.includes('abstract')) member.abstract = true
  return member
}

export const textToMembers = (text: string, methods: boolean): Member[] => lines(text).map((l) => parseMember(l, methods))

/** `name type PK FK=table.col NULL UNIQUE DEFAULT=x`, one column per line. */
export const columnsToText = (columns: readonly Column[]): string =>
  columns
    .map((c) =>
      [
        c.name,
        c.type,
        c.pk && 'PK',
        c.fk != null && (c.fk ? `FK=${c.fk}` : 'FK'),
        c.nullable && 'NULL',
        c.unique && 'UNIQUE',
        c.default != null && `DEFAULT=${c.default}`,
      ]
        .filter(Boolean)
        .join(' '),
    )
    .join('\n')

const COLUMN_FLAGS: Record<string, Partial<Column>> = {
  PK: { pk: true },
  FK: { fk: '' },
  NULL: { nullable: true },
  NULLABLE: { nullable: true },
  UNIQUE: { unique: true },
}

function parseColumn(line: string): Column {
  const [name = '', ...words] = line.split(/\s+/)
  const column: Column = { name, type: '' }
  // Words up to the first flag are the type ("double precision"), words after DEFAULT= belong to the default.
  let inType = true
  for (const word of words) {
    const flag = COLUMN_FLAGS[word.toUpperCase()]
    const [, key, value = ''] = /^(FK|DEFAULT)=(.*)$/i.exec(word) ?? []
    if (flag) Object.assign(column, flag)
    else if (key) column[key.toUpperCase() === 'FK' ? 'fk' : 'default'] = value
    else if (inType) {
      column.type += column.type ? ` ${word}` : word
      continue
    } else if (column.default != null) column.default += ` ${word}`
    inType = false
  }
  column.type ||= 'text'
  return column
}

export const textToColumns = (text: string): Column[] => lines(text).map(parseColumn)

/** Non-empty trimmed lines, or null. */
export function linesToList(text: string): string[] | null {
  const list = lines(text)
  return list.length ? list : null
}
