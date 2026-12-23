import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../../src/renderer')
const WORDS = new Set(['ease', 'linear', 'ease-in', 'ease-out', 'ease-in-out', 'step-start', 'step-end', 'infinite', 'alternate', 'reverse', 'both', 'backwards', 'forwards', 'none', 'running', 'paused'])
const keyframes = (css: string): string[] => [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((match) => match[1]!)
/** The names in `animation: rise 1s var(--ease), global(appear) 2s`. */
const names = (css: string): string[] => [...css.matchAll(/animation(?:-name)?:([^;}]+)/g)].flatMap((match) =>
  match[1]!.replaceAll(/(?!global)\b[\w-]+\((?:[^()]|\([^()]*\))*\)/g, (call) => (call.startsWith('global(') ? call : '')).match(/global\([\w-]+\)|(?<![\w.#-])[a-z][\w-]*/gi) ?? []).filter((name) => !WORDS.has(name))

it('moves only with keyframes that are there: a module sees its own, and those of all with `global(…)`', () => {
  const shared = keyframes(fs.readFileSync(path.join(ROOT, 'base.css'), 'utf8'))
  const lost: string[] = []
  for (const file of fs.globSync('{app,features,kit,lib}/**/*.module.css', { cwd: ROOT })) {
    const css = fs.readFileSync(path.join(ROOT, file), 'utf8')
    const known = new Set([...keyframes(css), ...shared.map((name) => `global(${name})`)])
    lost.push(...names(css).filter((name) => !known.has(name)).map((name) => `${file}: ${name}`))
  }
  expect(names('animation: rise var(--normal, 1s) cubic-bezier(0, 1, 0, 1) both, global(appear) 1s; animation-name: turn }')).toEqual(['rise', 'global(appear)', 'turn'])
  expect(lost).toEqual([])
})
