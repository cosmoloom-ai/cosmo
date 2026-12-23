import { describe, expect, test } from 'vitest'
import { find, parse, shown, type Command, type Group } from '../../src/cmd/command'
import { SECTIONS } from '../../src/cmd/table'
import { VERSION } from '../../src/core/version'
import { cosmo, usePlace } from './run'

usePlace()

const all = SECTIONS.flatMap((s) => s.groups).flatMap((group) => group.commands.map((command) => ({ group, command })))
const line = (group: Group, command: Command): string => ['cosmo', shown(group.name), shown(command.name)].filter(Boolean).join(' ')

describe('help', () => {
  test('cosmo alone prints the main commands, cosmo help all of them', async () => {
    const short = await cosmo([])
    const full = await cosmo(['help'])
    expect(short).toMatchObject({ code: 0, err: '' })
    expect(full.out.startsWith(short.out.trimEnd())).toBe(true)
    for (const title of ['WORKTREE CHECKPOINTS', 'SPARSE CHECKOUT', 'COMPUTER USE', 'MOBILE EMULATOR', 'LINEAR']) {
      expect(short.out).not.toContain(`${title}\n`)
      expect(full.out).toContain(`\n${title}`)
    }
    expect(full.out.split('\n').filter((l) => l.length > 120)).toEqual([])
  })

  test('every command but the internal ones is in it, and says how it is used', async () => {
    const { out } = await cosmo(['help'])
    for (const { group, command } of all.filter((it) => !it.command.internal && it.group.name !== '')) {
      expect(out).toContain(`cosmo ${shown(group.name)}`)
      expect(out, line(group, command)).toContain(shown(command.name))
      const answer = await cosmo([...line(group, command).split(' ').slice(1), '--help'])
      expect(answer, line(group, command)).toMatchObject({ code: 0, err: '' })
      expect(answer.out.replace(/\s+/g, ' ')).toContain(line(group, command))
    }
  })

  test('cosmo tells its version', async () => {
    for (const word of ['version', '--version', '-V']) expect(await cosmo([word])).toMatchObject({ code: 0, out: `${VERSION}\n` })
  })

  test('help for one command or group', async () => {
    expect((await cosmo(['help', 'gate', 'wait'])).out).toBe('usage: cosmo gate wait <id> [--timeout SECS]\n')
    expect((await cosmo(['gate', 'help'])).out).toMatch(/^ {2}cosmo gate create --question TEXT/)
    expect((await cosmo(['computer'])).out).toContain('cosmo computer list-apps')
  })

  test('what is wrong with the line goes to standard error, with exit code 2', async () => {
    expect(await cosmo(['frobnicate'])).toEqual({ code: 2, out: '', err: 'cosmo: unknown command `frobnicate`. Run `cosmo help`.\n' })
    const answer = await cosmo(['gate', 'wait', '--json'])
    expect(answer.code).toBe(2)
    expect(JSON.parse(answer.err)).toEqual({ error: { code: 'usage', message: 'usage: cosmo gate wait <id> [--timeout SECS]' } })
  })
})

test('no two commands share a name, and none hides another', () => {
  const spellings = all.map(({ group, command }) => line(group, command))
  expect(spellings.filter((name, i) => spellings.indexOf(name) !== i)).toEqual([])
  for (const { group, command } of all) expect(find(SECTIONS, line(group, command).split(' ').slice(1)).command).toBe(command)
})

test('completion offers every command in every shell', async () => {
  for (const shell of ['bash', 'zsh', 'fish', 'powershell', 'pwsh', 'elvish']) {
    const { code, out } = await cosmo(['completion', shell])
    expect(code).toBe(0)
    for (const { group, command } of all.filter((it) => !it.command.internal)) {
      for (const word of line(group, command).split(' ').slice(1, 3)) expect(out, shell).toContain(word)
    }
  }
  expect((await cosmo(['completion', 'tcsh'])).code).toBe(2)
})

/** As the skills, the prompts and the agents' hooks write them. */
const USED = [
  'agent start reviewer --kind codex --prompt "Review it" --timeout 60000',
  'report-agent --source kimi --agent kimi --state working --seq 3 --session s1 --message busy',
  'report-agent-session --source pi --agent pi --session s1 --seq 1',
  'release-agent --source pi --agent pi',
  'pane report-agent ws1.term1 --source pi --agent pi --state idle',
  'worktree set --comment "tests pass" --workspace-status in-review --json',
  'terminal wait ws1.term1 --for tui-idle --quiet-ms 500',
  'automation add --name N --prompt P --trigger daily --time 08:30 --extra-agent-args=--fast',
  'computer click --app notepad --x -5 --y 20 --restore-window',
  'emulator swipe 0.1 0.2 0.3 0.4 --duration 300',
  'mcp add pg --env A=1 -- npx -y server --json',
  'ports --all'
]

test('the lines agents are told to write are understood', () => {
  const words = (text: string): string[] => [...text.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!)
  // `--json` belongs to every command; `run` takes it off first.
  const own = (text: string): string[] => words(text).filter((word, i, all) => word !== '--json' || all.lastIndexOf('--', i) >= 0)
  for (const used of USED) expect(() => parse(find(SECTIONS, own(used))), used).not.toThrow(/usage|unknown|invalid/)
})
