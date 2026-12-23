import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import * as editorSettings from '../../src/core/editor_settings'
import { parseBlame } from '../../src/core/editor_settings/blame'
import { formatterArgv, includes, tokenize } from '../../src/core/editor_settings/formatter'
import { configDir } from '../../src/core/config/dir'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-editor-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

describe('the command of a formatter', () => {
  it('is split into words', () => {
    const cases: [string, string[]][] = [
      ['prettier --stdin-filepath ${file}', ['prettier', '--stdin-filepath', '${file}']],
      [`a 'b c' "d e"f  g`, ['a', 'b c', 'd ef', 'g']],
      [`a '' ""`, ['a', '', '']],
      ['  ', []]
    ]
    for (const [line, words] of cases) for (const platform of ['linux', 'win32'] as const) expect(tokenize(line, platform), line).toEqual(words)
    expect(tokenize(String.raw`a\ b "c\"d" 'e\f' \\g "h\i"`, 'linux')).toEqual(['a b', 'c"d', String.raw`e\f`, String.raw`\g`, String.raw`h\i`])
    expect(tokenize(String.raw`C:\bin\fmt.exe "C:\a b\x"`, 'win32')).toEqual([String.raw`C:\bin\fmt.exe`, String.raw`C:\a b\x`])
    for (const open of [`a 'b`, 'a "b']) expect(() => tokenize(open)).toThrow(/quote/i)
  })

  it('names the file and may not write it', () => {
    expect(formatterArgv('fmt ${file} --as=${relativeFile}', '/w/$&/a.ts', 'a.ts')).toEqual(['fmt', '/w/$&/a.ts', '--as=a.ts'])
    expect(() => formatterArgv(' ', '/w/a', 'a')).toThrow()
    expect(() => formatterArgv('prettier --write ${file}', '/w/a', 'a')).toThrow()
    expect(() => formatterArgv('gofmt -w', '/w/a', 'a')).toThrow()
  })

  it('covers the files its globs name', () => {
    const web = { command: 'x', include: [] }
    expect(['a.ts', 'src/deep/b.tsx', 'c.yml', 'd.rs'].map((f) => includes(web, f))).toEqual([true, true, true, false])
    const rust = { command: 'x', include: ['src/**/*.rs', '!src/gen/**'] }
    expect(['src/a.rs', 'src/gen/b.rs', 'a.rs'].map((f) => includes(rust, f))).toEqual([true, false, false])
  })
})

describe.skipIf(process.platform === 'win32')('formatting', () => {
  const file = path.join(root, 'a.md')
  const run = (command: string, text = 'typed\n', rel = 'a.md'): Promise<string | null> => {
    fs.writeFileSync(file, 'on disk\n')
    return editorSettings.format({ command, include: [] }, root, rel, text)
  }

  it('gives what the program prints', async () => {
    expect(await run('cat')).toBe('typed\n')
    expect(await run("sh -c 'cat > /dev/null; printf x'")).toBe('x')
    expect(await run('cat', 'x', 'a.rs')).toBeNull()
  })

  it('never empties a file', async () => {
    await expect(run("sh -c 'cat > /dev/null'")).rejects.toThrow()
    expect(await run("sh -c 'cat > /dev/null'", ' \n')).toBe('')
    await expect(run(`sh -c 'cat > /dev/null; printf formatted > "$1"' sh \${file}`)).rejects.toThrow()
    expect(fs.readFileSync(file, 'utf8')).toBe('on disk\n')
  })

  it('says what a failing program said', async () => {
    await expect(run("sh -c 'echo no such rule >&2; exit 2'")).rejects.toThrow(/no such rule/)
  })
})

it('blame reads the porcelain', () => {
  const out = 'abc123 3 3 1\nauthor Ada\nauthor-mail <a@x>\nauthor-time 1700000000\nsummary Fix it\nfilename a.rs\n\tauthor of x = 1;\n'
  expect(parseBlame(out)).toEqual({ sha: 'abc123', author: 'Ada', time: 1700000000, summary: 'Fix it', uncommitted: false })
  expect(parseBlame('0000000000 1 1 1\nauthor Not Committed Yet\n\tx')?.uncommitted).toBe(true)
  expect(parseBlame('')).toBeNull()
})

it('outside git there is no blame', async () => {
  expect(await editorSettings.blameLine(root, 'a.md', 1)).toBeNull()
})

it('settings are kept, tell of changes, and an odd value costs only itself', () => {
  const file = path.join(configDir(), 'editor.json')
  fs.mkdirSync(configDir(), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ word_wrap: false, eol: 'cr', later: { kept: true } }))
  expect(editorSettings.get()).toMatchObject({ word_wrap: false, eol: 'auto', format_on_save: false, formatters: {} })

  const seen: boolean[] = []
  const off = editorSettings.onChange((s) => seen.push(s.inline_blame))
  const before = editorSettings.get()
  editorSettings.update((s) => {
    s.inline_blame = true
    s.formatters[editorSettings.projectKey(root)] = { command: 'cat', include: [] }
  })
  editorSettings.update(() => {})
  off()
  expect(seen).toEqual([true])
  expect(before.inline_blame).toBe(false)
  expect(editorSettings.EditorSettings.formatter(editorSettings.get(), root)?.command).toBe('cat')
  expect(editorSettings.EditorSettings.formatter(editorSettings.get(), '/elsewhere')).toBeNull()
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  expect(saved).toMatchObject({ word_wrap: false, inline_blame: true, later: { kept: true } })
})
