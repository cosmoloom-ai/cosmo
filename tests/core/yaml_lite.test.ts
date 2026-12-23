import { expect, it } from 'vitest'
import { parse } from '../../src/core/yaml_lite'

it('reads repository settings', () => {
  const doc = `# cosmo.yaml
scripts:
  setup: |
    pnpm install
    echo done # kept inside a block
setupAgentStartupPolicy: wait-for-setup  # trailing comment
defaultTabs:
  - title: Agent
  - title: Git status
    command: git status --short
    color: "#3b82f6"
worktree:
  sharedDirectories:
  - .cache
  - 'node_modules'
retries: 3
quick: [one, "two"]
empty:
none: ~
map: {}
`
  expect(parse(doc)).toEqual({
    scripts: { setup: 'pnpm install\necho done # kept inside a block\n' },
    setupAgentStartupPolicy: 'wait-for-setup',
    defaultTabs: [{ title: 'Agent' }, { title: 'Git status', command: 'git status --short', color: '#3b82f6' }],
    worktree: { sharedDirectories: ['.cache', 'node_modules'] },
    retries: '3',
    quick: ['one', 'two'],
    empty: null,
    none: null,
    map: {}
  })
  expect(parse('')).toBeNull()
  expect(parse('# only a comment\n\n')).toBeNull()
})

it.each(['a: 1\na: 2\n', 'a:\n\t- x\n', 'a: "open\n', 'a: 1\n   b: 2\n', 'a: "x" y\n', 'a: !tag x\n'])('refuses %j', (bad) => {
  expect(() => parse(bad)).toThrow(/^line \d+: /)
})

it('refuses an alias to nothing', () => {
  expect(() => parse('a: *x\n')).toThrow(/alias/)
})
