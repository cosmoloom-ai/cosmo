import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { age, folder, write } from './util/session'
import { HistoryAgent, handoffPrompt, Roots, scan, search, SessionSummary, subagentChat, subagents } from '../../src/core/session/history'
import { scanLines } from '../../src/core/session/scan_lines'
import { sessionFiles } from '../../src/core/session/session_files'
import { snippet } from '../../src/core/session/session_search'
import { workedIn } from '../../src/core/session/worked_in'

const rootsIn = (base: string): Roots => ({ claude_projects: path.join(base, 'claude'), codex_sessions: path.join(base, 'codex') })

/** One conversation of each agent. */
function seed(): { roots: Roots; claude: string; codex: string } {
  const base = folder('history')
  const claude = write(path.join(base, 'claude/C--w-app/s1.jsonl'), [
    '{"type":"user","cwd":"C:\\\\w\\\\app","gitBranch":"main","sessionId":"s1","timestamp":"2026-12-01T10:00:00Z","message":{"role":"user","content":"Fix the login bug in auth.rs"}}',
    '{"type":"assistant","timestamp":"2026-12-01T10:00:05Z","message":{"model":"claude-opus-4-5","content":[{"type":"text","text":"The token expiry check was inverted."}]}}',
    '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"secret tool output zebra"}]}}',
    '{"type":"user","timestamp":"2026-12-01T10:01:00Z","message":{"content":[{"type":"text","text":"Now add a test"}]}}',
    '{"type":"ai-title","aiTitle":"Login bug fix","sessionId":"s1"}'
  ])
  write(path.join(base, 'claude/C--w-app/s1/subagents/agent-a1.jsonl'), ['{"type":"user","isSidechain":true,"message":{"content":"List files"}}'])
  write(path.join(base, 'claude/C--w-app/s1/subagents/agent-a1.meta.json'), '{"agentType":"Explore","description":"Find files","toolUseId":"toolu_1"}')
  const codex = write(path.join(base, 'codex/2026/12/02/rollout-2026-12-02T09-00-00-c-1.jsonl'), [
    '{"type":"session_meta","payload":{"id":"c-1","cwd":"/w/other","timestamp":"2026-12-02T09:00:00Z","git":{"branch":"dev"}}}',
    '{"type":"turn_context","payload":{"model":"gpt-5.5"}}',
    '{"type":"event_msg","payload":{"type":"user_message","message":"<environment_context>x</environment_context>"}}',
    '{"type":"event_msg","payload":{"type":"user_message","message":"Speed up the build"}}',
    '{"type":"event_msg","payload":{"type":"agent_message","message":"Enabled incremental compilation."}}'
  ])
  return { roots: rootsIn(base), claude, codex }
}

const prompt = (text: string, cwd = '/w'): string => JSON.stringify({ type: 'user', cwd, message: { content: text } })

describe('the projects agents worked in', () => {
  it('come once each, the last first; a worktree and a folder below stand for their project', async () => {
    const base = folder('worked')
    const roots = rootsIn(base)
    const home = process.env.COSMO_HOME_DIR!
    const made = (name: string): string => (fs.mkdirSync(path.join(home, name), { recursive: true }), path.join(home, name))
    const [shop, notes, tree] = [made('code/shop'), made('code/notes'), made('trees/shop-cart')]
    write(path.join(shop, '.git/HEAD'), 'ref: refs/heads/main')
    write(path.join(shop, '.git/worktrees/cart/commondir'), '../..')
    write(path.join(tree, '.git'), `gitdir: ${path.join(shop, '.git/worktrees/cart')}`)
    made('code/shop/api')
    const worked = (days: number, name: string, cwd: string): void => age(days, write(path.join(roots.claude_projects, name, 's.jsonl'), [prompt('Do it', cwd)]))
    worked(1, 'a', path.join(home, 'code/gone'))
    worked(2, 'b', home)
    worked(3, 'c', path.dirname(home))
    worked(4, 'd', tree)
    worked(6, 'e', path.join(shop, 'api'))
    worked(7, 'f', '')
    age(5, write(path.join(roots.codex_sessions, '2026/12/02/rollout-n.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'n', cwd: notes } }), '{"type":"event_msg","payload":{"type":"user_message","message":"Tidy up"}}'
    ]))
    expect(await workedIn(roots, 8)).toEqual([shop, notes].map((dir) => fs.realpathSync(dir)))
    expect(await workedIn(roots, 1)).toEqual([fs.realpathSync(shop)])
    expect(await workedIn(rootsIn(folder('nothing')), 8)).toEqual([])
  })
})

describe('list', () => {
  it('has the conversations of every agent', async () => {
    const { roots } = seed()
    const all = await scan(roots, 3650, 100)
    expect(all).toHaveLength(2)
    const claude = all.find((s) => s.agent === 'claude')!
    // The agent's own title wins.
    expect(claude).toMatchObject({
      id: 's1', title: 'Login bug fix', first_prompt: 'Fix the login bug in auth.rs', last_prompt: 'Now add a test', branch: 'main', model: 'claude-opus-4-5', subagents: 1,
      created: Date.parse('2026-12-01T10:00:00Z') / 1000
    })
    expect(SessionSummary.resumeCommand(claude)).toBe('claude --resume s1')
    expect([SessionSummary.inside(claude, 'C:\\w'), SessionSummary.inside(claude, 'C:\\w\\ap')]).toEqual([true, false])
    const codex = all.find((s) => s.agent === 'codex')!
    expect(codex).toMatchObject({ id: 'c-1', title: 'Speed up the build', branch: 'dev', model: 'gpt-5.5' })
    expect(SessionSummary.resumeCommand(codex)).toBe('codex resume c-1')
    expect([SessionSummary.matches(codex, 'build gpt-5.5'), SessionSummary.matches(codex, 'login')]).toEqual([true, false])
    const [sub] = await subagents(claude.path)
    expect(sub).toMatchObject({ description: 'Find files', agent_type: 'Explore', tool_use: 'toolu_1' })
    expect((await subagentChat(sub!.path)).map(({ item }) => item)).toEqual([{ type: 'user_message', text: 'List files' }])
  })

  it('finds files in folders of any age', async () => {
    const base = folder('history')
    write(path.join(base, 'codex/2026/12/18/rollout-a.jsonl'), ['{}'])
    write(path.join(base, 'claude/old-project/resumed.jsonl'), ['{}'])
    // Folders keep the time an entry was last added to them.
    age(30, ...['codex', 'codex/2026', 'codex/2026/12', 'claude', 'claude/old-project'].map((dir) => path.join(base, dir)))
    const files = await sessionFiles(rootsIn(base), Date.now() / 1000 - 60)
    expect(files.map((f) => path.basename(f.path)).sort()).toEqual(['resumed.jsonl', 'rollout-a.jsonl'])
  })

  it('is newest first, within its days and its limit', async () => {
    const base = folder('history')
    for (const [name, days] of [['old', 40], ['mid', 5], ['new', 1]] as const) age(days, write(path.join(base, `claude/p/${name}.jsonl`), [prompt(name)]))
    // A file without a conversation takes no place in the list.
    write(path.join(base, 'claude/p/empty.jsonl'), ['{"type":"summary"}'])
    const titles = async (days: number, limit: number): Promise<string[]> => (await scan(rootsIn(base), days, limit)).map((s) => s.title)
    expect(await titles(30, 10)).toEqual(['new', 'mid'])
    expect(await titles(3650, 1)).toEqual(['new'])
  })

  it('reads a file again when it grew within one tick of the clock', async () => {
    const base = folder('history')
    const file = write(path.join(base, 'claude/p/a.jsonl'), [prompt('first')])
    const time = new Date(Date.now() - 60_000)
    fs.utimesSync(file, time, time)
    const last = async (): Promise<string> => (await scan(rootsIn(base), 30, 1))[0]!.last_prompt
    expect(await last()).toBe('first')
    fs.appendFileSync(file, `${prompt('second')}\n`)
    fs.utimesSync(file, time, time)
    expect(await last()).toBe('second')
  })

  it('reads only the ends of very long conversations, and those once', async () => {
    const base = folder('history')
    const noise = `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(1 << 20) }] } })}\n`.repeat(8)
    const files = Array.from({ length: 6 }, (_, i) => write(path.join(base, `claude/p/${i}.jsonl`), `${prompt('start')}\n${noise}${prompt('end')}\n`))
    const time = new Date(Date.now() - 60_000)
    fs.utimesSync(files[0]!, time, time)
    for (let i = 0; i < 2000; i++) write(path.join(base, `claude/q${i % 50}/${i}.jsonl`), [prompt(`talk ${i}`)])
    const began = performance.now()
    const all = await scan(rootsIn(base), 30, 5000)
    expect(performance.now() - began).toBeLessThan(5000)
    expect(all).toHaveLength(2006)
    expect(all.find((s) => s.path === files[0])).toMatchObject({ first_prompt: 'start', last_prompt: 'end' })
    // A file with the time and size it had is not opened again: what it says now is not noticed.
    fs.writeFileSync(files[0]!, `${prompt('other')}\n${noise}${prompt('end')}\n`)
    fs.utimesSync(files[0]!, time, time)
    expect((await scan(rootsIn(base), 30, 5000)).find((s) => s.path === files[0])!.first_prompt).toBe('start')
  })

  it('knows agents by name', () => {
    expect(['Claude', 'claude_code', 'codex', 'x'].map(HistoryAgent.parse)).toEqual(['claude', 'claude', 'codex', null])
    expect(HistoryAgent.kind('claude')).toBe('claude_code')
    expect(Roots.user().claude_projects).toBe(path.join(process.env.COSMO_HOME_DIR!, '.claude/projects'))
  })
})

describe('search', () => {
  it('finds turns, not tool output', async () => {
    const { roots } = seed()
    const hits = await search(roots, 'expiry inverted')
    expect(hits).toMatchObject([{ user: false, count: 1, session: { id: 's1' }, snippet: 'The token expiry check was inverted.' }])
    expect(await search(roots, 'zebra')).toEqual([])
    expect(await search(roots, 'login', { agent: 'codex' })).toEqual([])
    expect(await search(roots, 'incremental', { agent: 'codex' })).toHaveLength(1)
    expect(await search(roots, 'login', { folder: '/elsewhere' })).toEqual([])
    expect(await search(roots, '  ')).toEqual([])
  })

  it('finds words that are written otherwise in the file, and what newer Codex builds wrote', async () => {
    const base = folder('history')
    write(path.join(base, 'claude/p/a.jsonl'), [prompt('say "hello" in C:\\new\\dir')])
    write(path.join(base, 'codex/2026/01/01/rollout-x.jsonl'), [
      '{"type":"session_meta","payload":{"id":"n","cwd":"/w"}}',
      '{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u","content":[{"type":"text","text":"Paint the fence"}]}}}'
    ])
    const found = async (query: string): Promise<number> => (await search(rootsIn(base), query)).length
    expect([await found('"hello"'), await found('c:\\new\\dir'), await found('fence')]).toEqual([1, 1, 1])
    expect((await scan(rootsIn(base), 30, 9)).map((s) => s.title)).toContain('Paint the fence')
  })

  it('takes a reply written in several records as one', async () => {
    const base = folder('history')
    const reply = (text: string): string => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
    write(path.join(base, 'claude/p/a.jsonl'), [prompt('go'), reply('first the red'), reply('then the blue'), prompt('red'), reply('blue')])
    expect(await search(rootsIn(base), 'red blue')).toMatchObject([{ count: 1, user: false }])
  })

  it('stops when the user typed on', async () => {
    const { roots } = seed()
    expect(await search(roots, 'expiry', { signal: AbortSignal.abort() })).toEqual([])
    const stop = new AbortController()
    const asked = search(roots, 'expiry', { signal: stop.signal })
    stop.abort()
    expect(await asked).toEqual([])
  })

  it('stops in the middle of a long conversation too', async () => {
    const file = write(path.join(folder(), 'a.jsonl'), Array.from({ length: 50_000 }, (_, i) => prompt(`${i} ${'x'.repeat(100)}`)))
    const stop = new AbortController()
    let taken = 0
    const read = (): void => {
      taken++
      stop.abort()
    }
    await scanLines(file, 0, { any: ['"user"'] }, read, stop.signal)
    expect(taken).toBeGreaterThan(0)
    expect(taken).toBeLessThan(10_000)
  })

  it('shows the match with what is around it', () => {
    const text = `${'a '.repeat(200)}NEEDLE ${'b '.repeat(200)}`
    const shown = snippet(text, 'needle', 60)
    expect(shown).toMatch(/^….*NEEDLE.*…$/)
    expect(shown.length).toBeLessThanOrEqual(62)
    // Lower case can be longer than the text itself.
    expect(snippet('\u0130\u0130\u0130 needle', 'needle', 60)).toContain('needle')
  })
})

describe('handoff', () => {
  it('is bounded and keeps the latest turns', () => {
    const turns = [{ user: true, text: 'Build the parser' }, ...Array.from({ length: 200 }, (_, i) => ({ user: i % 2 === 1, text: `turn ${i} ${'x'.repeat(300)}` }))]
    const made = handoffPrompt({ cwd: '/w', branch: 'main', plan: null, files: [], whole: '/w/all.md' }, turns, 6000)
    expect(made.length).toBeLessThanOrEqual(6000)
    for (const part of ['Build the parser', 'turn 199', 'Branch: main']) expect(made).toContain(part)
    expect(made).not.toContain('turn 10 ')
  })
})

describe('a subagent', () => {
  it('has all it said and did in its chat, at the times it did it', async () => {
    const base = folder('history')
    const file = path.join(base, 'agent-a.jsonl')
    const at = (second: number) => ({ isSidechain: true, timestamp: `2026-12-01T10:00:0${second}.000Z` })
    write(file, [
      { ...at(0), type: 'user', uuid: 'u1', message: { role: 'user', content: 'Find the routes' } },
      { ...at(1), type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'route' } }] } },
      { ...at(3), type: 'user', uuid: 'u2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '4 matches' }] } },
      { ...at(5), type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [{ type: 'text', text: 'Four routes.' }] } }
    ].map((record) => JSON.stringify(record)))
    const chat = await subagentChat(file)
    expect(chat.map(({ ts, item }) => [new Date(ts).getUTCSeconds(), item.type])).toEqual([[0, 'user_message'], [1, 'agent_text'], [1, 'tool_call'], [5, 'agent_text']])
    expect(chat[2]!.item).toMatchObject({ name: 'Grep', output: '4 matches', status: 'ok' })
    expect(await subagentChat(path.join(base, 'none.jsonl'))).toEqual([])
  })
})
