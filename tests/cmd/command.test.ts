import { describe, expect, test } from 'vitest'
import { command, find, Help, MANY, parse, Usage, type Section } from '../../src/cmd/command'

const run = (): void => {}
const SECTIONS: Section[] = [
  {
    title: 'TEST',
    groups: [
      {
        name: 'pane|panes',
        commands: [
          command({ name: '[list|ls]', run }),
          command({
            name: 'split',
            usage: '[<term>] [--ratio F]',
            takes: [0, 1],
            flags: { direction: 'text', ratio: 'number', lines: 'count', focus: 'switch', until: 'list', name: 'text' },
            also: { '--label': 'name', '-n': 'name' },
            run
          }),
          command({ name: 'run', usage: '<term> <command>', takes: [2, MANY], text: 1, flags: { enter: 'switch' }, run })
        ]
      },
      { name: 'agent', commands: [command({ name: 'start', takes: 1, tail: true, flags: { kind: 'text' }, run })] },
      { name: 'plugin', commands: [command({ name: 'action [list]', run }), command({ name: 'action invoke', takes: 1, run })] },
      { name: 'app', commands: [command({ name: 'do', takes: [1, MANY], raw: true, run })] },
      { name: '', commands: [command({ name: 'done', usage: '"summary"', takes: [1, MANY], text: 0, run })] }
    ]
  }
]

const read = (line: string) => parse(find(SECTIONS, line.split(' ').filter(Boolean)))
const problem = (line: string): string => {
  try {
    read(line)
  } catch (e) {
    expect(e).toBeInstanceOf(Usage)
    return (e as Error).message
  }
  throw new Error('it was accepted')
}

describe('finding a command', () => {
  test('by its name, an alias, or the group alone', () => {
    expect(find(SECTIONS, ['pane', 'ls']).command.name).toBe('[list|ls]')
    expect(find(SECTIONS, ['panes']).command.name).toBe('[list|ls]')
    expect(find(SECTIONS, ['plugin', 'action']).command.name).toBe('action [list]')
    expect(find(SECTIONS, ['plugin', 'action', 'invoke', 'x'])).toMatchObject({ command: { name: 'action invoke' }, args: ['x'] })
  })

  test('a mistyped one is said', () => {
    expect(() => find(SECTIONS, ['pan'])).toThrow('unknown command `pan`. Run `cosmo help`.')
    expect(() => find(SECTIONS, ['pane', 'lst'])).toThrow(/^unknown command `cosmo pane lst`\nusage: cosmo pane list \| split/)
    expect(() => find(SECTIONS, ['agent'])).toThrow('usage: cosmo agent start')
  })
})

describe('reading the arguments', () => {
  test('flags take their value either way, and the last one counts', () => {
    const a = read('pane split ws1.term1 --direction right --ratio=0.3 --until idle --until done --name a --label b --focus')
    expect(a).toMatchObject({ words: ['ws1.term1'], direction: 'right', ratio: 0.3, until: ['idle', 'done'], name: 'b', focus: true, lines: null })
    expect(read('pane split --focus --no-focus')).toMatchObject({ words: [], focus: false })
    expect(read('pane split -n -1').name).toBe('-1')
  })

  test('what is wrong is said instead of ignored', () => {
    expect(problem('pane split --lines')).toBe('`--lines` needs a value')
    expect(problem('pane split --lines 5m')).toBe('invalid --lines: 5m (a whole number)')
    expect(problem('pane split --ratio wide')).toBe('invalid --ratio: wide (a number)')
    expect(problem('pane split --rato 1')).toBe('unknown flag `--rato`\nusage: cosmo pane split [<term>] [--ratio F]')
    expect(problem('pane split -x')).toContain('unknown flag `-x`')
    expect(problem('pane split a b')).toContain('unexpected argument `b`')
    expect(problem('pane run ws1.term1')).toBe('usage: cosmo pane run <term> <command>')
  })

  test('a text keeps the flags the command does not know', () => {
    expect(read('pane run t git commit --amend --enter -m x')).toMatchObject({ words: ['t', 'git', 'commit', '--amend', '-m', 'x'], enter: true })
    expect(read('pane run t npm test -- --watch --enter')).toMatchObject({ words: ['t', 'npm', 'test', '--', '--watch', '--enter'], enter: false })
    expect(read('pane run t npm --help').words).toEqual(['t', 'npm', '--help'])
    // Right before the text the dashes only say that it starts.
    expect(read('pane run t -- --enter now').words).toEqual(['t', '--enter', 'now'])
    expect(problem('pane run t --entr now')).toContain('unknown flag `--entr` (write `--` before a text that starts with dashes)')
    expect(read('done added the --help flag').words).toEqual(['added', 'the', '--help', 'flag'])
  })

  test('what follows -- is kept apart where the command wants it', () => {
    expect(read('app do file.open --path x --json-like=1 --').words).toEqual(['file.open', '--path', 'x', '--json-like=1', '--'])
    expect(read('agent start amp --kind amp -- -m x --kind y')).toMatchObject({ words: ['amp'], kind: 'amp', tail: ['-m', 'x', '--kind', 'y'] })
  })

  test('--help asks about the command, never runs it', () => {
    for (const line of ['pane --help', 'pane help', 'pane split --help', 'done --help', 'pane run --help', 'pane run t --help']) {
      expect(() => read(line), line).toThrow(Help)
    }
  })
})
