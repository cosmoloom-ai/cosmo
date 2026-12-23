import { beforeAll, expect, it, vi } from 'vitest'
import { parseChord } from '../../src/shared/chord'

beforeAll(() => vi.stubGlobal('window', { cosmo: { platform: 'darwin' }, addEventListener: () => {} }))

it('finds what else keys do, in the same place only', async () => {
  const { alsoDoes } = await import('../../src/renderer/lib/keymap')
  const { setKeyOverrides } = await import('../../src/renderer/lib/commands')
  setKeyOverrides({ chords: { 'app.theme': [parseChord('Mod+N')] }, custom: [{ chord: parseChord('F7'), label: 'Build' }] })
  expect(alsoDoes(parseChord('Mod+N'), 'app.theme')).toBe('shortcut.new_task')
  // The user's own keys, and the numbered ones that cannot be changed.
  expect(alsoDoes(parseChord('F7'), 'app.theme')).toBe('Build')
  expect(alsoDoes(parseChord('Cmd+3'), 'app.theme')).toBe('shortcut.workspace_n')
  expect(alsoDoes(parseChord('Mod+Shift+F12'), 'app.theme')).toBeNull()
  // A shortcut inside terminals may repeat one that works everywhere: the nearer one runs.
  expect(alsoDoes(parseChord('Mod+N'), 'pane.focusDown')).toBeNull()
})

it('gives no two actions the same keys from the start', async () => {
  const { alsoDoes } = await import('../../src/renderer/lib/keymap')
  const { setKeyOverrides } = await import('../../src/renderer/lib/commands')
  const { defaultChords, SHORTCUTS } = await import('../../src/shared/shortcuts')
  setKeyOverrides({ chords: {}, custom: [] })
  const twice = SHORTCUTS.flatMap((shortcut) => defaultChords(shortcut, true).flatMap((chord) => alsoDoes(chord, shortcut.id) ?? []))
  expect(twice).toEqual([])
})
