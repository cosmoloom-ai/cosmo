import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { configDir } from '../../src/core/config/dir'
import * as termSettings from '../../src/core/term_settings'
import { TerminalSettings } from '../../src/core/term_settings'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-term-settings-'))
vi.stubEnv('COSMO_HOME_DIR', root)
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const file = path.join(configDir(), 'terminal.json')

it('settings of another version or edited by hand cost only the odd values', () => {
  fs.mkdirSync(configDir(), { recursive: true })
  fs.writeFileSync(
    file,
    JSON.stringify({ font_size: 900, line_height: 'tall', scrollback_lines: 1, cursor_style: 'star', shell: 'cmd', links_in_cosmo: true, quick_commands: [{ label: 'Test', command: 'npm test' }] })
  )
  expect(termSettings.get()).toMatchObject({
    font_size: termSettings.MAX_FONT,
    line_height: 1,
    scrollback_lines: 100,
    cursor_style: 'default',
    shell: 'cmd',
    shell_args: ['-l'],
    quick_commands: [{ label: 'Test', command: 'npm test', enter: false }]
  })
  expect(termSettings.get()).not.toHaveProperty('links_in_cosmo')
})

it('a change holds at once, in range, and tells once', () => {
  const sizes: number[] = []
  const off = termSettings.onChange((s) => sizes.push(s.font_size))
  termSettings.set((s) => (s.font_size = 2))
  termSettings.set((s) => (s.font_size = termSettings.MIN_FONT))
  off()
  expect(sizes).toEqual([termSettings.MIN_FONT])
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ font_size: termSettings.MIN_FONT, shell: 'cmd' })
})

it('zoom scales the text within limits', () => {
  const size = (font_size: number, zoom: number): number => TerminalSettings.textSize({ ...termSettings.get(), font_size, zoom })
  expect([size(10, 1.5), size(6, 0.5), size(48, 3)]).toEqual([15, termSettings.MIN_FONT, termSettings.MAX_FONT * 2])
  expect(TerminalSettings.terminalLimit({ ...termSettings.get(), max_terminals: 0 })).toBe(256)
  expect(TerminalSettings.terminalLimit({ ...termSettings.get(), max_terminals: 3 })).toBe(3)
})

it('a new terminal starts where the setting says', () => {
  const start = (new_cwd: termSettings.NewCwd, cwd_path = ''): string => TerminalSettings.startDir({ ...termSettings.get(), new_cwd, cwd_path }, '/focused', '/work')
  fs.mkdirSync(path.join(root, 'code'))
  expect(start('follow')).toBe('/focused')
  expect(start('workspace')).toBe('/work')
  expect(start('home')).toBe(root)
  expect(start('path', '~/code')).toBe(path.join(root, 'code'))
  expect(start('path', '~/gone')).toBe('/focused')
  expect(start('path', ' ')).toBe('/focused')
  expect([termSettings.expandHome('~'), termSettings.expandHome('~other/x')]).toEqual([path.join(root), '~other/x'])
})

it('imported themes come before the built-in ones', () => {
  expect(termSettings.chosenTheme()).toBeNull()
  const theme = { name: 'Mine', fg: '#fff', bg: '#000', cursor: '', selection: '', palette: [] }
  termSettings.set((s) => {
    s.imported_themes = [theme]
    s.theme = 'Mine'
  })
  expect(termSettings.chosenTheme()).toEqual(theme)
  termSettings.set((s) => (s.theme = 'no such theme'))
  expect(termSettings.chosenTheme()).toBeNull()
})

it('a workspace has its own quick commands', () => {
  const commands = [{ label: 'Dev', command: 'npm run dev', enter: true }]
  expect(termSettings.projectCommands(root)).toEqual([])
  termSettings.saveProjectCommands(root, commands)
  expect(termSettings.projectCommands(root)).toEqual(commands)
})
