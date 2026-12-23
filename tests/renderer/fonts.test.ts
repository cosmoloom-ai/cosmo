import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { get } from '../../src/core/term_settings'

vi.mock('../../src/renderer/lib/theme', () => ({ currentTheme: () => ({ colors: {}, dark: true }) }))

const css = path.resolve('src/renderer/base.css')
const text = fs.readFileSync(css, 'utf8')
const faces = [...text.matchAll(/@font-face \{([^}]*)\}/g)].map(([, face]) => ({
  family: /font-family: '?([^;']+)/.exec(face!)![1]!, isItalic: face!.includes('font-style: italic'), file: path.resolve(path.dirname(css), /url\('([^']+)'\)/.exec(face!)![1]!)
}))
const mono = /--mono: ([^;]+);/.exec(text)![1]!

it('come with the app, with a face for italics (L11)', () => {
  for (const { file } of faces) expect(fs.statSync(file).size, file).toBeGreaterThan(1000)
  expect(faces.filter(({ isItalic }) => isItalic).map(({ family }) => family)).toContain('Geist')
})

it('have the icons of Nerd Fonts in terminals, whatever font the user takes (T13)', async () => {
  expect(mono.split(', ')).toContain("'Symbols Nerd Font Mono'")
  expect(faces.map(({ family }) => family)).toContain('Symbols Nerd Font Mono')
  vi.stubGlobal('document', { documentElement: {} })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => (name === '--mono' ? mono : '') }))
  const { optionsOf } = await import('../../src/renderer/features/terminals/view/look')
  const settings = get()
  for (const font_family of ['', 'Fira Code']) expect(optionsOf({ ...settings, font_family }, false).fontFamily).toContain("'Symbols Nerd Font Mono'")
})
