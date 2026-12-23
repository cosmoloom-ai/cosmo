import { type Chord, chordId, parseChord, showChord } from '../../shared/chord'
import { type CommandId, SHORTCUTS, type ShortcutGroup } from '../../shared/shortcuts'
import { chordsOf, currentOverrides, MAC } from './commands'
import { t } from './i18n'

export interface KeyGroup {
  title: string
  rows: readonly { id: string; label: string; keys: string }[]
}

export const GROUPS: readonly ShortcutGroup[] = ['general', 'agents', 'panes', 'editor']
const DIGITS = '1–9'

/** Every shortcut as lists show it: the ones that can be changed, the numbered ones, Allow and Deny, and the user's own commands. */
export function keyGroups(): KeyGroup[] {
  const groups = GROUPS.map((group) => ({
    title: t(`shortcut.group_${group}`),
    rows: SHORTCUTS.filter((shortcut) => shortcut.group === group).map(({ id, label }) => ({ id: id as string, label: t(label), keys: chordsOf(id).map((chord) => showChord(chord, MAC)).join(' / ') || '—' }))
  }))
  groups[GROUPS.indexOf('agents')]!.rows.push(
    { id: 'workspace.select', label: t('shortcut.workspace_n'), keys: MAC ? `⌘${DIGITS}` : `Ctrl ${DIGITS}` },
    { id: 'session.select', label: t('shortcut.session_n'), keys: MAC ? `⌃${DIGITS}` : `Alt ${DIGITS}` },
    { id: 'permission', label: t('shortcut.approve'), keys: 'Y / N' }
  )
  const { custom } = currentOverrides()
  if (custom.length) groups.push({ title: t('shortcut.group_commands'), rows: custom.map(({ chord, label }, i) => ({ id: `custom ${i}`, label, keys: showChord(chord, MAC) })) })
  return groups
}

/** The rows with every word of `query` in their label, keys or group. */
export function filterKeys(groups: readonly KeyGroup[], query: string): KeyGroup[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return groups
    .map(({ title, rows }) => ({ title, rows: rows.filter(({ label, keys }) => words.every((word) => `${label} ${keys} ${title}`.toLocaleLowerCase().includes(word))) }))
    .filter(({ rows }) => rows.length)
}

/** What else these keys do in the same place; a shortcut that works only inside one part of the window may repeat one that works everywhere. */
export function alsoDoes(chord: Chord, self: CommandId | null): string | null {
  const id = chordId(chord, MAC)
  const context = (of: (typeof SHORTCUTS)[number]): string | undefined => ('context' in of ? of.context : undefined)
  const own = SHORTCUTS.find((shortcut) => shortcut.id === self)
  const other = SHORTCUTS.find((shortcut) => shortcut.id !== self && context(shortcut) === (own && context(own)) && chordsOf(shortcut.id).some((taken) => chordId(taken, MAC) === id))
  if (other) return t(other.label)
  if (own && context(own)) return null
  for (let n = 1; n <= 9; n++) {
    if (chordId(parseChord(`Mod+${n}`), MAC) === id) return t('shortcut.workspace_n')
    if (chordId(parseChord(MAC ? `Ctrl+${n}` : `Alt+${n}`), MAC) === id) return t('shortcut.session_n')
  }
  return own ? (currentOverrides().custom.find((custom) => chordId(custom.chord, MAC) === id)?.label ?? null) : null
}
