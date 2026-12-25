import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { GLYPHS } from '../../src/renderer/kit/file_icons/glyphs'
import { LOGOS } from '../../src/renderer/kit/file_icons/logos'
import { ALL, lookOfFile, lookOfFolder } from '../../src/renderer/kit/file_icons/names'
import { luminance, palette, SCHEMES } from '../../src/shared/theme'

const icons = path.join(import.meta.dirname, '../../src/renderer/kit/file_icons')
const contrast = (a: string, b: string): number => {
  const [low, high] = [luminance(a), luminance(b)].toSorted((x, y) => x - y)
  return (high! + 0.05) / (low! + 0.05)
}

it('knows a file by its whole name, its beginning, its ending, and where it is', () => {
  const of = (file: string): string => lookOfFile(file).join(' ')
  expect(of('src/cart.ts')).toBe('@typescript blue')
  expect(of('src/Cart.TSX')).toBe('@react sky')
  expect(of('types/cart.d.ts')).toBe('@typescript teal')
  expect(of('package.json')).toBe('@nodedotjs green')
  expect(of('data/package.other.json')).toBe('braces yellow')
  expect(of('tsconfig.node.json')).toBe('@typescript indigo')
  expect(of('vite.config.mts')).toBe('@vite violet')
  expect(of('.env.local')).toBe('sliders yellow')
  expect(of('Dockerfile')).toBe('@docker blue')
  expect(of('Dockerfile.prod')).toBe('@docker blue')
  expect(of('README.md')).toBe('info sky')
  expect(of('docs/window.md')).toBe('@markdown sky')
  // Only the text of a licence, and not a program that is about one.
  expect(of('src/license.ts')).toBe('@typescript blue')
  expect(of('.github/workflows/ci.yml')).toBe('@githubactions blue')
  expect(of('ci.yml')).toBe('@yaml red')
  expect(of('.cosmo/diagrams/shop.json')).toBe('nodes violet')
  // A test is one in every language, in the colour of what it is written in.
  expect(['tests/cart.test.ts', 'cart.spec.js', 'cart_test.go', 'test_cart.py'].map(of)).toEqual(['flask blue', 'flask yellow', 'flask sky', 'flask blue'])
  expect(['what', 'notes.unknown', '', '.', 'a.'].map(of)).toEqual(Array(5).fill('file slate'))
})

it('knows a folder by its name, with or without what stands around it', () => {
  expect(lookOfFolder('packages/shop/src')).toEqual(['code', 'green'])
  expect(lookOfFolder('.github')).toEqual(['@github', 'slate'])
  expect(lookOfFolder('src/__tests__')).toEqual(lookOfFolder('Tests'))
  expect(lookOfFolder('src/cart')).toBeNull()
  expect(lookOfFolder('')).toBeNull()
})

it('has a picture for every name, says none twice, and carries no logo that nothing shows', () => {
  const shown = new Set(['file'])
  for (const table of ALL) for (const [name, [picture]] of table) {
    expect(name, picture).toBe(name.toLowerCase())
    shown.add(picture)
  }
  const drawn = [...Object.keys(GLYPHS), ...[...LOGOS.keys()].map((name) => `@${name}`)]
  expect([...shown].filter((name) => !drawn.includes(name))).toEqual([])
  expect(drawn.filter((name) => !shown.has(name))).toEqual([])
  const source = fs.readFileSync(path.join(icons, 'names.ts'), 'utf8')
  for (const text of source.split(/^const (?:ENDINGS|NAMES|FOLDERS) = /m).slice(1)) {
    const names = [...text.split('\n])')[0]!.matchAll(/\['[^']+', '[^']+', '([^']+)'\]/g)].flatMap(([, list]) => list!.split(' '))
    expect(names.length).toBeGreaterThan(100)
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([])
  }
})

it('is readable on the page of every theme, light and dark', () => {
  const tones = [...fs.readFileSync(path.join(icons, 'file_icon.module.css'), 'utf8').matchAll(/data-tone='(\w+)'\] \{ --tone: light-dark\((#\w{6}), (#\w{6})\)/g)]
  expect(tones).toHaveLength(13)
  const weak = [true, false].flatMap((dark) => SCHEMES.filter((scheme) => scheme.dark === dark).flatMap(({ name }) => {
    const { sheet } = palette(dark, { dark_theme: dark ? name : null, light_theme: dark ? null : name, accent: null, custom: {} })
    return tones.filter(([, , light, night]) => contrast(dark ? night! : light!, sheet) < 3).map(([, tone]) => `${tone} on ${name}`)
  }))
  expect(weak).toEqual([])
})
