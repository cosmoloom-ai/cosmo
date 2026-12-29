import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Markdown } from '../../src/renderer/kit/markdown'

const shown = (text: string): string => renderToStaticMarkup(createElement(Markdown, { text })).replace(/<[^>]*>/g, '').trim()

it.each([
  ['In C:\\Users\\ada\\.claude\\my\\_x now', 'In C:\\Users\\ada\\.claude\\my\\_x now'],
  ['See ~\\.claude\\settings.json, %APPDATA%\\.cosmo and (D:\\.git)', 'See ~\\.claude\\settings.json, %APPDATA%\\.cosmo and (D:\\.git)'],
  // Written for Markdown, with two of them.
  ['C:\\\\Users\\\\ada\\\\.claude', 'C:\\Users\\ada\\.claude'],
  ['Not \\*bold\\*, 1\\. and a\\_b', 'Not *bold*, 1. and a_b']
])('a path of Windows keeps its backslashes, other signs are written as Markdown says (F14): %j', (text, seen) => {
  expect(shown(text)).toBe(seen)
})
