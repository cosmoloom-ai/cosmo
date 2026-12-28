import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, onTestFinished } from 'vitest'
import { age, folder, write } from './util/session'
import { chatSearch, type Question } from '../../src/core/chat_search'
import { snippet } from '../../src/core/chat_search/index'
import { Service } from '../../src/core/chat_search/service'
import { SessionDb } from '../../src/core/orchestrator/session_db'
import type { ChatItem } from '../../src/core/session'
import { folded, wordsOf } from '../../src/core/util/folded'

const record = (type: 'user' | 'assistant', content: string, more = {}): string =>
  JSON.stringify({ type, cwd: '/w/shop', ...more, message: type === 'user' ? { content } : { content: [{ type: 'text', text: content }] } })
const prompt = (text: string, more = {}): string => record('user', text, more)
const reply = (text: string): string => record('assistant', text)

/** A place for conversations, with an index of its own. */
function setUp() {
  const base = folder('search')
  const roots = { claude_projects: path.join(base, 'claude'), codex_sessions: path.join(base, 'codex') }
  const places = { roots, projects: [] as string[] }
  const file = path.join(base, 'index.db')
  let service = new Service(file)
  // Windows deletes no folder with an open file in it.
  onTestFinished(() => service.close())
  /** As if some time had gone by. */
  const again = (): void => {
    service.close()
    service = new Service(file)
  }
  const ask = async (query: string, more: Partial<Question> = {}) => (await service.search(places, { query, ...more }, null)).hits
  return {
    base, places, file, again, ask,
    claude: (name: string, ...lines: string[]) => write(path.join(roots.claude_projects, 'p', `${name}.jsonl`), lines),
    codex: (name: string, ...lines: string[]) => write(path.join(roots.codex_sessions, '2026/12/02', `rollout-${name}.jsonl`), lines),
    ids: async (query: string, more: Partial<Question> = {}) => (await ask(query, more)).map(({ session }) => session.id),
    service: () => service
  }
}

describe('what was said is found', () => {
  it('in prompts and replies, not in what tools wrote', async () => {
    const t = setUp()
    t.claude('s1', prompt('Fix the login bug in auth.rs'), reply('The token expiry check was inverted.'), '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"secret tool output zebra"}]}}')
    t.codex('c-1', '{"type":"session_meta","payload":{"id":"c-1","cwd":"/w/other"}}', '{"type":"event_msg","payload":{"type":"user_message","message":"Speed up the build"}}', '{"type":"event_msg","payload":{"type":"agent_message","message":"Enabled incremental compilation."}}')
    expect(await t.ask('expiry inverted')).toMatchObject([{ user: false, count: 1, kept: null, session: { id: 's1', agent: 'claude_code' }, snippet: 'The token expiry check was inverted.' }])
    expect([await t.ids('zebra'), await t.ids('  '), await t.ids('login', { agent: 'codex' }), await t.ids('login', { folder: '/w/other' })]).toEqual([[], [], [], []])
    expect([await t.ids('incremental', { agent: 'codex' }), await t.ids('login', { folder: '/w' })]).toEqual([['c-1'], ['s1']])
  })

  it('by parts of words, short words and signs, in any order, but all in one message', async () => {
    const t = setUp()
    t.claude('a', prompt('say "hello" in C:\\new\\dir'), prompt('go to getUserName'), reply('ok'))
    expect(await Promise.all(['"hello"', 'c:\\new\\dir', 'username', 'go', 'username go', 'to username', 'hello username', 'he%lo', 'dir" OR "x'].map(async (query) => (await t.ids(query)).length))).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 0])
  })

  it('whether or not the marks of its letters are written', async () => {
    const t = setUp()
    t.claude('a', prompt('Siparişi İPTAL eden kullanıcıya ışık göster'))
    expect(await Promise.all(['siparis', 'SİPARİŞİ', 'iptal kullanici', 'isik goster', 'ışık'].map(async (query) => (await t.ids(query)).length))).toEqual([1, 1, 1, 1, 1])
    expect((await t.ask('kullanici'))[0]!.snippet).toBe('Siparişi İPTAL eden kullanıcıya ışık göster')
  })

  it('and a reply in several records counts as one message', async () => {
    const t = setUp()
    t.claude('a', prompt('go'), reply('first the red'), reply('then the blue'), prompt('red'), reply('blue'))
    expect(await t.ask('red blue')).toMatchObject([{ count: 1, user: false }])
    expect(await t.ask('red')).toMatchObject([{ count: 2, snippet: 'first the red then the blue' }])
  })

  it('the last conversation first, at most as many as asked for, since a time', async () => {
    const t = setUp()
    for (const [name, days] of [['old', 40], ['mid', 5], ['new', 1]] as const) age(days, t.claude(name, prompt('the same words')))
    expect(await t.ids('same')).toEqual(['new', 'mid', 'old'])
    expect(await t.ids('same', { limit: 2 })).toEqual(['new', 'mid'])
    expect(await t.ids('same', { since: Date.now() / 1000 - 10 * 86_400 })).toEqual(['new', 'mid'])
  })
})

describe('the index follows the conversations', () => {
  it('reads on where it was, also in the middle of a reply', async () => {
    const t = setUp()
    const file = t.claude('a', prompt('first question'), reply('the answer is red'))
    expect(await t.ids('red')).toEqual(['a'])
    // What is read already is not read again: that it says something else now is not noticed.
    const was = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, was.replace('first question', 'other question'))
    fs.appendFileSync(file, [reply('and blue'), prompt('second question'), ''].join('\n'))
    t.again()
    expect([await t.ids('first'), await t.ids('other'), await t.ids('second')]).toEqual([['a'], [], ['a']])
    expect(await t.ask('red blue')).toMatchObject([{ count: 1, user: false }])
    expect(await t.ask('question')).toMatchObject([{ count: 2, session: { last_prompt: 'second question' } }])
  })

  it('forgets what was deleted, and reads anew what took its place', async () => {
    const t = setUp()
    const [gone, other] = [t.claude('gone', prompt('about apples')), t.claude('other', prompt('about apples and pears'))]
    expect((await t.ids('apples')).toSorted()).toEqual(['gone', 'other'])
    fs.rmSync(gone)
    fs.writeFileSync(`${other}.new`, `${prompt('about plums')}\n`)
    fs.renameSync(`${other}.new`, other)
    t.again()
    expect([await t.ids('apples'), await t.ids('plums')]).toEqual([[], ['other']])
    const db = new DatabaseSync(t.file, { readOnly: true })
    expect(db.prepare('SELECT count(*) AS n FROM turns').get()).toEqual({ n: 1 })
    db.close()
  })

  it('is one for all programs of Cosmo that look at the same time', async () => {
    const t = setUp()
    for (let i = 0; i < 30; i++) t.claude(`c${i}`, prompt(`talk ${i}`), reply('the word'))
    const other = new Service(t.file)
    const [mine, theirs] = await Promise.all([t.ask('word', { limit: 99 }), other.search(t.places, { query: 'word', limit: 99 }, null)])
    expect([mine.length, theirs.hits.length]).toEqual([30, 30])
    expect(mine.every(({ count }) => count === 1)).toBe(true)
    other.close()
  })

  it('is made anew when it is damaged, or of another version', async () => {
    const t = setUp()
    t.claude('a', prompt('still here'))
    expect(await t.ids('still')).toEqual(['a'])
    t.service().close()
    fs.writeFileSync(t.file, 'no database at all, but long enough to be taken for one '.repeat(100))
    t.again()
    expect(await t.ids('still')).toEqual(['a'])
    t.service().close()
    const db = new DatabaseSync(t.file)
    db.exec('PRAGMA user_version = 99')
    db.close()
    t.again()
    expect(await t.ids('still')).toEqual(['a'])
  })

  it('answers with what it has when the rest takes long, and says how much is missing', async () => {
    const t = setUp()
    for (let i = 0; i < 40; i++) t.claude(`c${i}`, prompt('the word'))
    const early = await t.service().search(t.places, { query: 'word' }, 0)
    expect(early.left).toBeGreaterThan(0)
    const all = await t.service().search(t.places, { query: 'word' }, null)
    expect([all.hits.length, all.left]).toEqual([40, 0])
  })

  it('is open to nobody else', async () => {
    write(path.join(process.env.COSMO_HOME_DIR!, '.claude/projects/p/a.jsonl'), [prompt('mine alone')])
    expect(chatSearch.isBuilt()).toBe(false)
    const found = await chatSearch.search({ roots: { claude_projects: path.join(process.env.COSMO_HOME_DIR!, '.claude/projects'), codex_sessions: '/none' }, projects: [] }, { query: 'alone' })
    expect(found).toMatchObject({ hits: [{ session: { id: 'a' } }], left: 0 })
    expect(chatSearch.isBuilt()).toBe(true)
    if (process.platform !== 'win32') expect(fs.statSync(path.join(process.env.COSMO_CONFIG_DIR!, 'chats')).mode & 0o777).toBe(0o700)
  })
})

describe('sessions that only Cosmo keeps', () => {
  const keep = (root: string, id: string, conversation: string | null, agent: string, ...items: ChatItem[]): SessionDb => {
    const db = new SessionDb(path.join(root, '.cosmo/runs'))
    const saved = { id, spec: { title: `About ${id}`, seat: { agent } }, state: 'done', cwd: root, branch: 'main', started: 5, session: conversation }
    db.put({ id, record: JSON.stringify(saved), written: Date.now() }, null, () => ({ reset: true, first_seq: 1, entries: items.map((item, i) => ({ seq: i + 1, ts: 1, key: null, item })), rest: {} }) as never)
    return db
  }

  it('are found as well, those of agents without a record of their own', async () => {
    const t = setUp()
    const [shop, other] = [folder('shop'), folder('other')]
    t.places.projects.push(shop)
    const db = keep(shop, 'r1', null, 'opencode', { type: 'user_message', text: 'Paint the fence' }, { type: 'thinking', text: 'a secret thought' }, { type: 'agent_text', text: 'It is green now.' })
    await keep(other, 'r2', null, 'opencode', { type: 'user_message', text: 'Paint the fence' }).close()
    expect(await t.ask('fence')).toMatchObject([{ kept: { root: shop, id: 'r1' }, user: true, session: { id: 'r1', title: 'About r1', agent: 'opencode', cwd: shop } }])
    expect([await t.ids('green'), await t.ids('secret')]).toEqual([['r1'], []])
    // What the user took away is gone here too.
    db.remove('r1')
    await db.close()
    t.again()
    expect(await t.ids('fence')).toEqual([])
  })

  it('come once: from the record of the agent while there is one', async () => {
    const t = setUp()
    const shop = folder('shop')
    t.places.projects.push(shop)
    const file = t.claude('conv-1', prompt('Paint the fence'))
    await keep(shop, 'r1', 'conv-1', 'claude_code', { type: 'user_message', text: 'Paint the fence' }).close()
    expect(await t.ask('fence')).toMatchObject([{ kept: null, session: { id: 'conv-1' } }])
    // Claude Code deletes its own after a month.
    fs.rmSync(file)
    t.again()
    expect(await t.ask('fence')).toMatchObject([{ kept: { id: 'r1' } }])
  })
})

it('shows a match with what is around it', () => {
  const shown = snippet(`${'a '.repeat(200)}NEEDLE ${'b '.repeat(200)}`, 'needle', 60)
  expect(shown).toMatch(/^….*NEEDLE.*…$/)
  expect(shown.length).toBeLessThanOrEqual(62)
  expect(snippet('\u0130\u0130\u0130 needle', 'needle', 60)).toContain('needle')
})

it('keeps every letter in its place when it leaves out their marks', () => {
  for (const text of ['İIıŞşĞğÜüÖöÇç', 'ﬁne ß Ǆ', 'e\u0301te\u0301', '日本 👍🏽 ok', 'ΑΣ']) expect(folded(text)).toHaveLength(text.length)
  expect(folded('İIıŞşĞğÜüÖöÇç')).toBe('iiissgguuoocc')
  expect(wordsOf('  Sipariş  İPTAL ')).toEqual(['siparis', 'iptal'])
})
