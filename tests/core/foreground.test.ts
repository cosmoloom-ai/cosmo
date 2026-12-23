import './util/sandbox'
import { describe, expect, it } from 'vitest'
import { type Details, type Foreground, hintIn, lookup, selectJob, selectTree } from '../../src/core/foreground'
import { identify, words } from '../../src/core/foreground/identify'
import { type Process, ProcessTable } from '../../src/core/process_table'

type Row = Partial<Process> & { argv?: string[]; hint?: string }

/** A computer with these processes: `[pid, parent, name, more]`. */
function computer(...rows: [pid: number, ppid: number, name: string, more?: Row][]): [ProcessTable, Map<number, Details>] {
  const processes = rows.map(([pid, ppid, name, { argv: _argv, hint: _hint, ...more } = {}]) => ({ pid, ppid, name, pgid: 0, tpgid: 0, started: 0, cpu: 0, memory: 0, ...more }))
  return [new ProcessTable(processes), new Map(rows.map(([pid, , , more]) => [pid, { argv: more?.argv ?? null, hint: more?.hint ?? null }]))]
}

const agent = (name: string, pid: number, process: string, hinted = false): Foreground => ({ kind: 'agent', value: { agent: name, pid, process, hinted } })

describe('an agent is known', () => {
  it('by the name of its command', () => {
    const names = { 'claude.exe': 'claude', '/usr/local/bin/codex': 'codex', 'Cursor-Agent.cmd': 'cursor', 'kiro-cli': 'kiro', 'C:\\Users\\me\\npm\\gemini.ps1': 'gemini' }
    for (const [name, label] of Object.entries(names)) expect(lookup(name), name).toBe(label)
    expect(['muse-bin-0.1.0-R708.1', 'muse-binary', 'pwsh.exe', 'cargo'].map(lookup)).toEqual(['muse', null, null, null])
  })

  it('by the script a runtime or a shell runs', () => {
    const cases: [string | null, ...string[]][] = [
      ['qwen', 'node', '/usr/lib/node_modules/@qwen-code/qwen-code/dist/index.js'],
      ['pi', 'node', 'C:\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js'],
      ['kimi', 'node', '--no-warnings', '/g/node_modules/@moonshot-ai/kimi-code/dist/main.mjs'],
      ['mastracode', 'bun', '-r', './preload.js', '/g/node_modules/mastracode/dist/cli.js', '--yes'],
      ['claude', 'pwsh', '-NoLogo', '-File', 'C:\\tools\\claude.ps1'],
      ['codex', 'powershell', '-ExecutionPolicy', 'Bypass', '-Command', "& 'C:\\npm\\codex.ps1' --yolo"],
      ['claude', 'powershell', '/NoProfile', '/File', 'claude.ps1'],
      ['claude', 'pwsh', '/usr/local/bin/claude.ps1'],
      ['codex', 'cmd', '/d', '/c', '"codex.cmd" --yolo'],
      ['gemini', 'cmd', '/c', 'call gemini'],
      ['hermes', 'python3.12', '-X', 'utf8', '/opt/hermes/hermes-agent', 'chat'],
      ['claude', 'bash', '--', '/usr/local/bin/claude'],
      ['claude', '-zsh', '/usr/local/bin/claude'],
      // A program or a module that only mentions an agent is not that agent.
      [null, 'node', '-e', "require('codex')"],
      [null, 'node', "--eval=require('codex')"],
      [null, 'node', '/work/codex-notes/index.js'],
      [null, 'python3', '-c', 'codex'],
      [null, 'python3', '-m', 'codex'],
      [null, 'bash', '-c', 'codex'],
      [null, 'bash', '-ic', 'codex'],
      [null, 'pwsh', '-EncodedCommand', 'YwBvAGQAZQB4AA=='],
      [null, 'tmux', 'new', 'claude']
    ]
    for (const [label, ...argv] of cases) expect(identify({ name: argv[0]!, argv }), argv.join(' ')).toBe(label)
    expect(identify({ name: 'bash', argv: null }), 'a shell without its command line says nothing').toBeNull()
    expect(identify({ name: '.codex-wrapped', argv: ['codex', '--yolo'] }), 'a wrapper keeps the name it was started as').toBe('codex')
    expect(words('node "C:\\a b\\claude.js"  --x')).toEqual(['node', 'C:\\a b\\claude.js', '--x'])
  })

  it('by what a wrapper says in its environment', () => {
    expect(['PATH=/bin\0COSMO_AGENT=claude\0TERM=xterm\0', 'COSMO_AGENT=not-an-agent\0', 'HOME=/root\0'].map(hintIn)).toEqual(['claude', null, null])
  })
})

describe('in the foreground of a terminal', () => {
  const job = { pgid: 200, tpgid: 200 }
  const shell = (tpgid: number): Row => ({ pgid: 100, tpgid })

  it('is the job of the shell, the hint of its wrapper first', () => {
    const inner: [number, number, string, Row] = [201, 200, 'codex', job]
    expect(selectJob(100, ...computer([100, 1, 'zsh', shell(200)], [200, 100, 'fence', job], inner))).toEqual(agent('codex', 201, 'codex'))
    expect(selectJob(100, ...computer([100, 1, 'zsh', shell(200)], [200, 100, 'fence', { ...job, hint: 'claude' }], inner))).toEqual(
      agent('claude', 200, 'COSMO_AGENT=claude', true)
    )
    expect(selectJob(100, ...computer([100, 1, 'zsh', shell(100)], [200, 100, 'claude', job])), 'at its prompt').toEqual({ kind: 'shell' })
    expect(selectJob(100, ...computer([100, 1, 'zsh', shell(200)], [200, 100, 'vim', job]))).toEqual({ kind: 'other' })
    expect(selectJob(7, ...computer([100, 1, 'zsh', shell(200)])), 'the shell ended').toEqual({ kind: 'other' })
  })

  it('the leader counts more than a wrapper, a program more than a script', () => {
    const script: [number, number, string, Row] = [206, 200, 'node', { ...job, argv: ['node', '/g/node_modules/@qwen-code/qwen-code/dist/index.js'] }]
    const [make, amp, wrapped]: [number, number, string, Row][] = [[200, 100, 'make', job], [207, 200, 'amp', job], [208, 200, '.claude-wrapped', { ...job, argv: ['claude'] }]]
    const sh: [number, number, string, Row] = [100, 1, 'bash', shell(200)]
    expect(selectJob(100, ...computer(sh, [200, 100, 'gemini', job], wrapped!))).toEqual(agent('gemini', 200, 'gemini'))
    expect(selectJob(100, ...computer(sh, make!, script, amp!, wrapped!))).toEqual(agent('claude', 208, '.claude-wrapped'))
    expect(selectJob(100, ...computer(sh, make!, script, amp!))).toEqual(agent('amp', 207, 'amp'))
    expect(selectJob(100, ...computer(sh, make!, script))).toEqual(agent('qwen', 206, 'node'))
  })

  it('where the system tells no foreground group, only when asked to guess', () => {
    const lost = computer([100, 1, 'zsh', shell(0)], [150, 100, 'gemini', { pgid: 150 }], [200, 100, 'codex', { pgid: 200 }])
    expect(selectJob(100, ...lost)).toEqual({ kind: 'other' })
    process.env.COSMO_PROCESS_DETECTION = 'child-groups'
    try {
      expect(selectJob(100, ...lost)).toEqual(agent('codex', 200, 'codex'))
      expect(selectJob(100, ...computer([100, 1, 'zsh', shell(0)]))).toEqual({ kind: 'shell' })
    } finally {
      delete process.env.COSMO_PROCESS_DETECTION
    }
  })

  it('on Windows is the outermost agent under the shell', () => {
    const [table, details] = computer(
      [10, 1, 'pwsh.exe'], [11, 10, 'node.exe', { argv: ['node', 'C:\\x\\node_modules\\@qwen-code\\qwen-code\\dist\\index.js'] }], [12, 11, 'claude.exe'],
      [20, 1, 'pwsh.exe'], [21, 20, 'cargo.exe'], [30, 1, 'cmd.exe'], [40, 1, 'pwsh.exe'], [41, 40, 'codex.exe'], [42, 40, 'gemini.exe']
    )
    expect(selectTree(10, table, details), 'it runs the inner one').toEqual(agent('qwen', 11, 'node.exe'))
    expect(selectTree(30, table, details)).toEqual({ kind: 'shell' })
    for (const shell of [20, 99, 40]) expect(selectTree(shell, table, details), `below ${shell}`).toEqual({ kind: 'other' })
  })
})
