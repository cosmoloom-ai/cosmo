import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DEFAULT_PREFS } from '../../src/shared/prefs'

// Rules about the source itself that no test of a function would notice.

const src = path.resolve('src')
const files = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file)).map((file) => file.split(path.sep).join('/'))
const text = new Map(files.map((file) => [file, fs.readFileSync(path.join(src, file), 'utf8')]))
/** What stands between the brackets that open at `from`. */
function inBrackets(code: string, from: number): string {
  let depth = 0
  for (let at = from; at < code.length; at++) {
    if ('({['.includes(code[at]!)) depth++
    else if (')}]'.includes(code[at]!) && --depth === 0) return code.slice(from, at + 1)
  }
  return code.slice(from)
}

it('only `home.ts` asks the system where the home folder is, so tests and a second Cosmo can have one of their own (F7)', () => {
  const asks = /\bhomedir\(|\benv\.(HOME|USERPROFILE|APPDATA|LOCALAPPDATA)\b/
  expect(files.filter((file) => asks.test(text.get(file)!))).toEqual(['core/home.ts'])
})

it('programs start through `process.ts`; what starts one itself opens no window on Windows (P1)', () => {
  const direct = files.filter((file) => /^import \{[^}]*\bspawn\b[^}]*\} from 'node:child_process'/m.test(text.get(file)!))
  // The guard, which Windows has not; the new version of the app itself, and a program only Linux has.
  const visible = ['core/process/guard.ts', 'core/update/apply.ts', 'core/workspace/lock.ts']
  expect(direct.filter((file) => !text.get(file)!.includes('windowsHide: true')).toSorted()).toEqual(visible)
  expect(direct.toSorted()).toEqual([
    'core/automations/precheck.ts', 'core/process.ts', 'core/process/guard.ts', 'core/process/tree.ts', 'core/ptyd/start.ts', 'core/update/apply.ts', 'core/wire/local.ts',
    'core/workspace/lock.ts', 'main/features/terminals.ts'
  ])
})

it('whoever waits for a program says how long, or how it is stopped (P1)', () => {
  const endless = files.flatMap((file) => {
    const code = text.get(file)!
    const imported = [...code.matchAll(/^import \{([^}]+)\} from '[^']*\/process(?:\/run)?'/gm)].flatMap(([, list]) => list!.split(','))
    const own = imported.flatMap((name) => {
      const [, called, as] = /^\s*(run|runBytes|capture)(?:\s+as\s+(\w+))?\s*$/.exec(name) ?? []
      return called ? [as ?? called] : []
    })
    return own.flatMap((name) => [...code.matchAll(new RegExp(`(?<![.\\w]|function )${name}\\(`, 'g'))]
      .map(({ index }) => inBrackets(code, index + name.length)).filter((call) => !/\blimit\b|\bsignal\b|LIMIT/.test(call)).map((call) => `${file}: ${name}${call.slice(0, 120)}`))
  })
  expect(endless).toEqual([])
})

it('the app asks what an agent can do, not which one it is (R5)', () => {
  const asks = /\bagent\b[^\n]{0,12}[!=]== '(claude_code|codex|antigravity|ollama|opencode|cursor)'/
  expect(files.filter((file) => /^(main|renderer)\//.test(file) && asks.test(text.get(file)!))).toEqual([])
})

it('the user can turn animations off, and what moves without end asks for that (L10)', () => {
  expect(DEFAULT_PREFS.animations).toBe(true)
  const endless = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.css')).flatMap((file) =>
    fs.readFileSync(path.join(src, file), 'utf8').split('\n').filter((line) => line.includes('infinite') && !line.includes("[data-motion='on']")).map((line) => `${path.basename(file)} ${/^\S+/.exec(line)![0]}`))
  // The pet stands still with a rule of its own.
  expect(endless.filter((one) => !one.startsWith('pet.module.css'))).toEqual([])
})

it('the window reads PDFs, arranges diagrams and parses Mermaid only in workers (E6)', () => {
  const heavy = /^import (?!type)[^\n]*(?:core\/mermaid_parse'|core\/diagrams\/layout'|pdfjs-dist\/build\/)/m
  const users = files.filter((file) => file.startsWith('renderer/') && heavy.test(text.get(file)!))
  expect(users.length).toBeGreaterThan(3)
  expect(users.filter((file) => !file.endsWith('worker.ts'))).toEqual([])
})

it('the core knows neither Electron nor the app around it, so that it runs in tests, in the command and in small processes', () => {
  const leads = files.filter((file) => /^(core|shared)\//.test(file)).flatMap((file) =>
    [...text.get(file)!.matchAll(/(?:^(?:import|export) [^'\n]*?|\bimport\()'([^']+)'/gm)].flatMap(([, from]) => {
      const to = from!.startsWith('.') ? path.posix.join(path.posix.dirname(file), from!) : from!
      return /^(electron$|main\/|renderer\/|cmd\/)/.test(to) ? [`${file}: ${to}`] : []
    }))
  expect(leads).toEqual([])
})

it('nothing the window loads needs Node: it would stay empty, and only a test with a real window would say so (X5)', () => {
  const loaded = new Set(files.filter((file) => file.startsWith('renderer/')))
  const needs: string[] = []
  // What is added while it runs is looked through as well.
  for (const file of loaded) {
    for (const [, what, from] of text.get(file)!.matchAll(/^(?:import|export) (?!type\b)(?:([^'\n]*?) from )?'([^']+)'/gm)) {
      const onlyTypes = /^\{/.test(what ?? '') && what!.slice(1, -1).split(',').every((name) => name.trim().startsWith('type '))
      if (onlyTypes) continue
      if (/^(node:|electron$)/.test(from!)) needs.push(`${file}: ${from}`)
      const at = path.posix.join(path.posix.dirname(file), from!)
      const found = from!.startsWith('.') && [`${at}.ts`, `${at}.tsx`, `${at}/index.ts`].find((one) => text.has(one))
      if (found) loaded.add(found)
    }
  }
  expect(needs).toEqual([])
})
