import path from 'node:path'
import { folder, home, write } from './util/sandbox'
import { describe, expect, it } from 'vitest'
import { builtinShared, NamedTheme } from '../../src/core/term_themes'
import { importGhostty, importWarp, parseGhostty, parseWarp } from '../../src/core/term_themes/import'
import { Theme } from '../../src/core/vt/theme'

describe('themes', () => {
  it('the built-in ones are complete', () => {
    expect(builtinShared()).toHaveLength(9)
    for (const theme of builtinShared()) {
      const colors = [theme.fg, theme.bg, theme.cursor, theme.selection, ...theme.palette]
      expect(colors.map(NamedTheme.rgb), theme.name).toEqual(colors)
      expect(theme.palette, theme.name).toHaveLength(16)
    }
    const dark = builtinShared().filter(NamedTheme.isDark).map((t) => t.name)
    expect(dark).not.toContain('Solarized Light')
    expect(dark).toContain('Dracula')
  })

  it('go over the app colours, which fill what is missing', () => {
    const theme = NamedTheme.over({ name: 'Mine', fg: '#fff', bg: '000000', cursor: 'no colour', selection: '', palette: ['', '#ff0000'] }, Theme.dark())
    expect(theme).toMatchObject({ fg: '#ffffff', bg: '#000000', cursor: Theme.dark().cursor, selection_bg: '#3f3f3f' })
    expect(theme.palette16.slice(0, 3)).toEqual([Theme.dark().palette16[0], '#ff0000', Theme.dark().palette16[2]])
  })
})

describe('imports', () => {
  it('a Ghostty config brings colours, its theme, font and cursor', async () => {
    const dir = folder('themes')
    write(path.join(dir, 'Night'), 'background = 101010\nforeground = #e0e0e0\npalette = 1=#ff0000\n')
    const config = '# mine\ntheme = light:Day,dark:Night\nfont-family = "Iosevka Term"\nfont-family = Emoji\nfont-size = 15\ncursor-style = bar\npalette = 2=00ff00\n'
    const { theme, ...rest } = await parseGhostty(config, 'Ghostty', [dir])
    expect(theme).toMatchObject({ name: 'Ghostty (Night)', bg: '#101010', fg: '#e0e0e0' })
    expect(theme!.palette.slice(0, 3)).toEqual(['', '#ff0000', '#00ff00'])
    expect(rest).toEqual({ font_family: 'Iosevka Term', font_size: 15, cursor_style: 'bar' })
    expect((await parseGhostty('font-size = 12', 'G', [])).theme, 'no colours, no theme').toBeNull()
  })

  it('finds the config in the home folder', async () => {
    expect(await importGhostty()).toBeNull()
    const config = process.platform === 'win32' ? path.join(home, 'AppData/Local/ghostty') : path.join(home, '.config/ghostty')
    write(path.join(config, 'config'), 'theme = Own\nfont-size = 14')
    write(path.join(config, 'themes/Own'), 'background=#111\nforeground=#eee')
    expect(await importGhostty()).toMatchObject({ font_size: 14, theme: { name: 'Ghostty (Own)', bg: '#111111' } })
  })

  it('Warp themes', async () => {
    const yaml = `accent: '#ff79c6' # pink
background: '#1d1f21'
foreground: "#c5c8c6"
details: darker
terminal_colors:
  normal:
    black: '#000000'
    red: '#cc6666'
  bright:
    black: '#666666'
    white: '#ffffff'
`
    const theme = parseWarp(yaml, 'base16 tomorrow')!
    expect(theme).toMatchObject({ name: 'base16 tomorrow', bg: '#1d1f21', fg: '#c5c8c6', cursor: '#ff79c6' })
    expect([0, 1, 8, 15].map((i) => theme.palette[i])).toEqual(['#000000', '#cc6666', '#666666', '#ffffff'])
    expect(parseWarp('background:\n  top: "#101010"\n  bottom: "#202020"\nforeground: "#fff"', 'x')?.bg, 'a gradient').toBe('#101010')
    expect([parseWarp('details: darker\n', 'x'), parseWarp(': [', 'x')]).toEqual([null, null])
    write(path.join(home, '.warp/themes/standard/night_owl.yaml'), yaml)
    write(path.join(home, '.warp/themes/notes.txt'), 'nothing')
    expect((await importWarp()).map((t) => t.name)).toEqual(['night owl'])
  })
})
