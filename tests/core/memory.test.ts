import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { setLocale } from '../../src/core/i18n'
import * as memory from '../../src/core/memory'
import { Store } from '../../src/core/store'
import { useTemp } from './util/temp'

const temp = useTemp()
let store: Store
let dir: string
beforeEach(() => {
  setLocale('en')
  store = new Store(temp.at('shop'))
  dir = store.memoryDir()
})

const on = (name: string): string => path.join(dir, `${name}.md`)
const body = (name: string): string => fs.readFileSync(on(name), 'utf8')
const age = (name: string, seconds: number): void => fs.utimesSync(on(name), new Date(), new Date(Date.now() - seconds * 1000))
const names = (): string[] => memory.list(store).map((n) => n.name)

it('lists the README first, then the newest', () => {
  expect(memory.list(store)).toEqual([])
  for (const name of ['old', 'new']) temp.write(on(name), `# ${name}\n`)
  temp.write(path.join(dir, 'picture.png'), 'x')
  memory.ensureReadme(store)
  age('old', 100)
  age('README', 1000)
  expect(names()).toEqual(['README', 'new', 'old'])
  fs.writeFileSync(on('README'), 'mine')
  memory.ensureReadme(store)
  expect(body('README')).toBe('mine')
})

it('names notes in every language', () => {
  expect(['Öneriler', 'Kararlar', 'api / auth'].map(memory.noteName)).toEqual(['öneriler', 'kararlar', 'api-auth'])
})

describe('saving from the editor', () => {
  const save = (name: string, text: string, opened: memory.Opened | null): string => memory.saveIn(dir, name, text, opened)
  const refused = (name: string, text: string, opened: memory.Opened | null): string => {
    try {
      return save(name, text, opened)
    } catch (e) {
      return e instanceof memory.SaveError ? e.kind : String(e)
    }
  }

  it('makes, changes and renames a note', () => {
    expect(save(' API notes ', 'one', null)).toBe('api-notes')
    expect(save('api-notes', 'two', { name: 'api-notes', loaded: 'one' })).toBe('api-notes')
    expect(save('Decisions', 'three', { name: 'api-notes', loaded: 'two' })).toBe('decisions')
    expect(names()).toEqual(['decisions'])
    expect(body('decisions')).toBe('three')
  })

  it('never writes over another note, or over what an agent added meanwhile', () => {
    save('a', 'a', null)
    save('b', 'b', null)
    expect(refused('A', 'x', null)).toBe('exists')
    expect(refused('b', 'x', { name: 'a', loaded: 'a' })).toBe('exists')
    memory.append(store, 'a', 'Lead', 'learned')
    expect(refused('a', 'x', { name: 'a', loaded: 'a' })).toBe('changed_on_disk')
    expect(refused('c', 'x', { name: 'a', loaded: 'a' })).toBe('changed_on_disk')
    expect(names().sort()).toEqual(['README', 'a', 'b'])
    expect(() => save('a', 'x', { name: 'a', loaded: 'a' })).toThrow('"a" changed on disk after you opened it')
  })

  it('keeps a note whose name differs only in case, and writes a deleted one again', () => {
    temp.write(on('Plan'), 'p')
    expect(save('plan', 'q', { name: 'Plan', loaded: 'p' })).toBe('Plan')
    expect(names()).toEqual(['Plan'])
    fs.rmSync(on('Plan'))
    expect(save('Plan', 'r', { name: 'Plan', loaded: 'q' })).toBe('Plan')
    expect(body('Plan')).toBe('r')
  })
})

it('adds dated entries, and never replaces a note it cannot read', () => {
  expect(memory.append(store, 'Build Tips', 'Lead', ' use make \n')).toBe('build-tips')
  memory.append(store, 'build tips', 'Reviewer', 'or just')
  expect(body('build-tips')).toMatch(/^# Build Tips\n\n- use make \(Lead, t=\d+\)\n\n- or just \(Reviewer, t=\d+\)\n$/)
  fs.writeFileSync(on('latin'), Buffer.from('caf\xe9', 'latin1'))
  expect(() => memory.append(store, 'latin', 'Lead', 'x')).toThrow(/is not UTF-8 text/)
  expect(fs.readFileSync(on('latin'), 'latin1')).toBe('café')
})

it('sums a note up in a line', () => {
  expect(memory.summary('# Title\n\n- **Use** make\nmore')).toBe('**Use** make')
  expect(memory.summary('# Only a title\n')).toBe('')
  expect(memory.summary('é'.repeat(120))).toBe(`${'é'.repeat(100)}…`)
})

it('tells agents which notes there are, and what the newest say, within a budget', () => {
  memory.ensureReadme(store)
  expect(memory.promptPreamble(store)).toMatch(/\nNo notes yet\.\n$/)
  temp.write(on('big'), 'b'.repeat(7000))
  temp.write(on('small'), 'small note')
  temp.write(on('middle'), 'm'.repeat(2000))
  age('small', 20)
  age('middle', 10)
  const text = memory.promptPreamble(store)
  expect(text).toContain(`Shared memory lives in \`${dir}\``)
  expect(text.match(/^- `.*?`/gm)).toEqual(['- `big.md`', '- `middle.md`', '- `small.md`'])
  expect(text.match(/^#### .*/gm)).toEqual(['#### big.md', '#### small.md'])
  expect(text).not.toContain('README')
  fs.writeFileSync(on('README'), 'Our own rules')
  expect(memory.promptPreamble(store)).toContain('#### README.md\nOur own rules\n')
})
