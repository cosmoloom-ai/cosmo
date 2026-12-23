import { folder } from './util/sandbox'
import { eventually, open, settings } from './orchestrator/bench'
import { agent, useCli } from './orchestrator/programs'
import { commit, git, repo, write } from './util/repo'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { AppConfig, workspace_trust } from '../../src/core/config'
import { Seat } from '../../src/core/crew'
import * as inbox from '../../src/core/inbox'
import * as missions from '../../src/core/missions'
import { Mission, Step } from '../../src/core/missions'
import { MissionDriver } from '../../src/core/missions/driver'
import type { Orchestrator } from '../../src/core/orchestrator'

// Whole missions in a real repository: stand-in agents in real terminals, real worktrees, real merges.
useCli()

/** What a stand-in knows: its brief, how often an agent worked on this step (`turn`, from 1), and how to change files. */
const HANDS = `
const told = args.map((arg) => /\\S+\\.prompt\\.md/.exec(arg)?.[0]).find(Boolean)
const brief = told ? fs.readFileSync(told, 'utf8') : ''
const step = /^# (?!Cosmo run)(?:Review: )?(.*)$/m.exec(brief)?.[1] ?? ''
const isReview = brief.includes('# Review: ')
const counter = path.join(process.env.TALLY, (isReview ? 'review ' : '') + step)
const turn = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1
fs.writeFileSync(counter, String(turn))
const git = (...words) => spawnSync('git', words, { encoding: 'utf8' })
const put = (name, text) => { fs.mkdirSync(path.dirname(here(name)), { recursive: true }); fs.writeFileSync(here(name), text) }
const save = (message) => { git('add', '-A'); git('commit', '-qm', message) }
const done = (text) => cosmo(['done', text])
const stop = () => { hook({ hook_event_name: 'Stop', session_id: 's-1' }); process.stdout.write('❯ ') }
const rest = () => { stop(); typed(stop); setInterval(() => {}, 1000) }
`

interface Bench {
  root: string
  o: Orchestrator
  driver: MissionDriver
  /** The mission as it is on disk. */
  now: () => Mission
  phases: () => string[]
  /** How often an agent worked on a step. */
  turns: (step: string) => number
  asked: string[]
  /** Another driver on the same sessions, as after a restart of the app. */
  again: () => MissionDriver
}

const step = (id: string, more: Partial<Step> = {}): Step => ({ ...Step.from({ id, title: id, brief: `Do ${id}.` }), ...more })

async function bench(script: string, steps: Step[], more: Partial<Mission> = {}, silent = 60_000, within = ''): Promise<Bench> {
  const root = path.join(repo(), within)
  if (within) {
    write(root, { 'page.txt': 'page' })
    commit(root, 'page')
    workspace_trust.setTrusted(root, true)
  }
  const tally = folder('tally')
  const config = settings(agent('claude', `process.env.TALLY = ${JSON.stringify(tally)}\n${HANDS}${script}`))
  config.worktree_dir = folder('worktrees')
  const o = await open(root, config)
  const { store } = o.workspace
  const watcher = o.workspace.watch()
  onTestFinished(() => watcher.close())
  const mission = missions.add(store, { ...Mission.new_('Shop', 'Make the shop better.', 'main'), review: 'none', steps, ...more })
  const asked: string[] = []
  const drive = (): MissionDriver => {
    const driver = new MissionDriver(o, config, silent)
    driver.on('asks', ({ question }) => asked.push(`${question.kind} ${question.step?.id ?? ''}`.trim()))
    driver.on('over', () => asked.push('over'))
    const clock = setInterval(() => driver.tick(), 50)
    onTestFinished(() => {
      clearInterval(clock)
      driver.close()
    })
    return driver
  }
  const now = (): Mission => missions.get(store, mission.id)!
  return {
    root, o, driver: drive(), now, asked, again: drive,
    phases: () => now().steps.flatMap(({ id, attempts }) => attempts.map(({ phase }) => `${id} ${phase}`)),
    turns: (name) => (fs.existsSync(path.join(tally, name)) ? Number(fs.readFileSync(path.join(tally, name), 'utf8')) : 0)
  }
}

const fileOn = (root: string, branch: string, name: string): string => git(root, 'show', `${branch}:${name}`)
const long = { timeout: 60_000 }

describe('a mission', long, () => {
  it('has every step done in a worktree of its own, in order, and brings all of it together in its branch', async () => {
    const { root, driver, now, asked, o } = await bench(`
      put(step + '.txt', step + (fs.existsSync(here('types.txt')) ? ' with types' : ''))
      if (step === 'cart') save('cart'); // The others forget to commit.
      done('made ' + step)`,
      [step('types', { owns: ['types.txt'], checks: ['test -f types.txt'] }), step('cart', { owns: ['cart.txt'], needs: ['types'] }), step('mail', { owns: ['mail.txt'], needs: ['types'] })])
    await driver.approve(now().id)
    await eventually(() => now().state).toBe('done')
    const { branch, steps } = now()
    expect(['types.txt', 'cart.txt', 'mail.txt'].map((name) => fileOn(root, branch, name))).toEqual(['types', 'cart with types', 'mail with types'])
    expect(steps.map(({ attempts }) => attempts.map(({ report }) => report)), JSON.stringify(steps.map(({ attempts }) => attempts))).toEqual([['made types'], ['made cart'], ['made mail']])
    await eventually(() => now().steps.every(({ attempts }) => attempts.every(({ closed }) => closed))).toBe(true)
    // Their worktrees are gone, the mission's own is there; the user's branch and folder are as they were.
    expect(git(root, 'worktree', 'list').split('\n')).toHaveLength(2)
    expect(git(root, 'log', '--format=%s', 'main')).toBe('init')
    expect(fs.existsSync(path.join(root, 'cart.txt'))).toBe(false)
    expect(asked).toEqual(['over'])
    expect(inbox.load(o.workspace.store), 'steps do not write to the Inbox').toEqual([])

    await driver.deliver(now().id)
    expect(fs.readFileSync(path.join(root, 'mail.txt'), 'utf8')).toBe('mail with types')
  })

  it('starts from another branch than the one that is checked out, and goes back into that one only', async () => {
    const { root, driver, now } = await bench("put('new.txt', fs.readFileSync(here('old.txt'), 'utf8') + ' and more'); done('did it')", [step('one')], { base: 'release' })
    git(root, 'switch', '-qc', 'release')
    // Not `.cosmo`, where the mission is.
    write(root, { 'old.txt': 'of the release' })
    git(root, 'add', 'old.txt')
    git(root, 'commit', '-qm', 'release')
    git(root, 'switch', '-q', 'main')
    await driver.approve(now().id)
    await eventually(() => now().state).toBe('done')
    expect(fileOn(root, now().branch, 'new.txt')).toBe('of the release and more')
    await expect(driver.deliver(now().id)).rejects.toThrow('`release` is not checked out')
    git(root, 'switch', '-q', 'release')
    await driver.deliver(now().id)
    expect(fileOn(root, 'release', 'new.txt')).toBe('of the release and more')
  })

  it('sends a step back whose check fails, with what the check said', async () => {
    const { root, driver, now, turns, o } = await bench(`
      put('sum.txt', turn === 1 ? 'wrong' : 'right')
      done('turn ' + turn)`,
      [step('sum', { owns: ['sum.txt'], checks: ['grep -q right sum.txt || { echo "expected right, got $(cat sum.txt)"; exit 3; }'] })])
    await driver.approve(now().id)
    await eventually(() => now().state).toBe('done')
    expect(turns('sum')).toBe(2)
    const [attempt] = now().steps[0]!.attempts
    expect([attempt!.fixes, fileOn(root, now().branch, 'sum.txt')]).toEqual([1, 'right'])
    expect(JSON.stringify(o.chat(attempt!.run!)!.entries)).toContain('expected right, got wrong')
  })

  it('does not take “done” for an answer when nothing was done', async () => {
    const { driver, now, phases, asked } = await bench(`done('all good')`, [step('lazy', { owns: ['src'] })], { limits: { parallel: 2, rounds: 1, fixes: 1, tokens: null } })
    await driver.approve(now().id)
    await eventually(() => asked).toEqual(['stuck lazy'])
    expect([phases(), now().steps[0]!.attempts[0]!.why]).toEqual([['lazy failed'], expect.stringContaining('Nothing is changed in your worktree.')])
  })

  it('has the second of two steps that changed the same line fix the conflict; the branch is never half merged', async () => {
    const { root, driver, now } = await bench(`
      if (turn === 1) { put('a.txt', step + '\\n'); hold('../go'); save(step) }
      else { git('merge', 'cosmo/shop'); put('a.txt', 'one and two\\n'); save('both') }
      done('changed a')`,
      [step('one'), step('two')])
    await driver.approve(now().id)
    await eventually(() => now().steps.flatMap(({ attempts }) => attempts.map(({ cwd }) => cwd)).filter(Boolean)).toHaveLength(2)
    for (const { attempts } of now().steps) fs.writeFileSync(path.join(path.dirname(attempts[0]!.cwd!), 'go'), '')
    await eventually(() => now().state).toBe('done')
    expect(fileOn(root, now().branch, 'a.txt')).toBe('one and two')
    expect(now().steps.map(({ attempts }) => attempts[0]!.fixes).sort()).toEqual([0, 1])
  })

  it('tries again with another agent when one ends without a word, and tells it what went wrong', async () => {
    const { driver, now, phases, asked } = await bench(`
      if (turn === 2) put('seen.txt', brief)
      if (turn > 1) done('did it')`,
      [step('hard')])
    await driver.approve(now().id)
    await eventually(() => now().state).toBe('done')
    expect(phases()).toEqual(['hard failed', 'hard merged'])
    expect(fileOn(driver['agents'].workspace.root, now().branch, 'seen.txt')).toContain('What went wrong before')
    expect(asked).toEqual(['over'])
  })

  it('has another agent review the work, which cannot be merged before that one is content', async () => {
    const { root, driver, now, turns, o } = await bench(`
      if (isReview) return void (turn === 1 ? cosmo(['done', '--failed', 'a.txt:1 says nothing']) : done('good'))
      put('a.txt', turn === 1 ? '' : 'something')
      done('wrote it')`,
      [step('text', { owns: ['a.txt'] })], { review: 'agent', reviewer: Seat.default() })
    await driver.approve(now().id)
    await eventually(() => now().state).toBe('done')
    expect([turns('text'), turns('review text'), fileOn(root, now().branch, 'a.txt')]).toEqual([2, 2, 'something'])
    expect(now().steps[0]!.attempts[0]!.runs, 'both reviews count').toHaveLength(3)
    expect(o.runs().filter((run) => run.mission!.reviews).map((run) => run.permission)).toEqual(['plan', 'plan'])
  })

  it('has only large changes reviewed, whatever tests and texts came with a small one', async () => {
    const { driver, now, turns, o } = await bench(`
      if (isReview) return void done('good')
      const lines = (n) => Array.from({ length: n }, (_, i) => 'line ' + i).join('\\n') + '\\n'
      put('src/' + step + '.ts', lines(step === 'big' ? 400 : 20))
      put('tests/' + step + '.test.ts', lines(900))
      put('README.md', lines(900))
      done('wrote it')`,
      [step('small'), step('big', { needs: ['small'] })], { review: 'large', reviewer: Seat.default() })
    await driver.approve(now().id)
    await eventually(() => now().state).toBe('done')
    expect(now().steps.map(({ attempts }) => attempts[0]!.size)).toEqual([20, 400])
    expect([turns('review small'), turns('review big'), o.runs().length]).toEqual([0, 1, 3])
  })

  it('lets two agents race and the user pick', async () => {
    const { root, driver, now, asked, phases } = await bench(`put('who.txt', process.cwd()); done('here')`, [step('race', { seats: [Seat.default(), Seat.default()], owns: ['who.txt'] })])
    await driver.approve(now().id)
    await eventually(() => asked).toEqual(['choose race'])
    const [first, second] = now().steps[0]!.attempts
    driver.choose(now().id, second!.id)
    await eventually(() => now().state).toBe('done')
    expect(phases()).toEqual(['race lost', 'race merged'])
    expect(fileOn(root, now().branch, 'who.txt')).toBe(second!.cwd)
    expect(fs.existsSync(first!.cwd!), 'what was not taken can still be looked at').toBe(true)
  })
})

describe('an agent of a mission', long, () => {
  it('that rests without a report is asked for one, and has failed when it stays silent', async () => {
    const { driver, now, o } = await bench(`rest()`, [step('mute')], { limits: { parallel: 1, rounds: 1, fixes: 1, tokens: null } }, 300)
    await driver.approve(now().id)
    await eventually(() => now().steps[0]!.attempts[0]?.phase).toBe('failed')
    const [attempt] = now().steps[0]!.attempts
    expect(attempt!.why).toBe('The agent stopped without a report.')
    const said = o.chat(attempt!.run!)!.entries.filter(({ item }) => item.type === 'user_message' && item.text.includes('has no report from you yet'))
    expect(said).toHaveLength(2)
  })

  it('that the user stops pauses the mission: nobody new starts behind their back', async () => {
    const { driver, now, o, asked, phases } = await bench(`turn === 1 ? rest() : done('ok')`, [step('one')])
    await driver.approve(now().id)
    await eventually(() => o.runs()[0]?.state).toBe('idle')
    o.stop(now().steps[0]!.attempts[0]!.run!)
    await eventually(() => asked).toEqual(['trouble'])
    expect([now().state, now().trouble, o.runs().length]).toEqual(['paused', 'You stopped the agent of “one”', 1])
    driver.resume(now().id)
    await eventually(() => now().state).toBe('done')
    expect(phases()).toEqual(['one failed', 'one merged'])
  })
})

describe('after a restart of Cosmo', long, () => {
  it('a mission goes on where it was, and starts nobody twice', async () => {
    const { root, driver, now, o, again, turns } = await bench(`put(step + '.txt', step); hold('../go'); done(step)`, [step('one', { owns: ['one.txt'] }), step('two', { owns: ['two.txt'], needs: ['one'] })])
    await driver.approve(now().id)
    await eventually(() => now().steps[0]!.attempts[0]?.cwd ?? null).not.toBeNull()
    driver.close()
    // It went down after the agent was started and before that was put down.
    missions.edit(o.workspace.store, now().id, (mission) => void Object.assign(mission.steps[0]!.attempts[0]!, { run: null, runs: [] }))
    fs.writeFileSync(path.join(path.dirname(o.runs()[0]!.cwd), 'go'), '')
    await eventually(() => o.runs()[0]!.reported).toBe(true)
    again()
    await eventually(() => now().state).toBe('done')
    expect([turns('one'), turns('two'), o.runs().length]).toEqual([1, 1, 2])
    expect(fileOn(root, now().branch, 'two.txt')).toBe('two')
  })

  it('a merge is not done twice', async () => {
    const { root, driver, now, again, o } = await bench(`put('one.txt', 'one'); done('one')`, [step('one', { owns: ['one.txt'] })])
    await driver.approve(now().id)
    await eventually(() => now().steps[0]!.attempts[0]?.closed).toBe(true)
    driver.close()
    const { branch } = now()
    const tip = git(root, 'rev-parse', branch)
    const [attempt] = now().steps[0]!.attempts
    // As if the merge had been made and Cosmo had gone down before it said so.
    git(root, 'worktree', 'add', '-q', attempt!.cwd!, attempt!.branch!)
    missions.edit(o.workspace.store, now().id, (mission) => {
      mission.state = 'running'
      Object.assign(mission.steps[0]!.attempts[0]!, { phase: 'merging', closed: false })
    })
    again()
    await eventually(() => now().state).toBe('done')
    expect(git(root, 'rev-parse', branch)).toBe(tip)
  })
})

it('begins nothing in a folder the user does not trust', async () => {
  const { root, driver, now, o, again } = await bench(`done('hi')`, [step('one')])
  driver.close()
  workspace_trust.setTrusted(root, false)
  missions.edit(o.workspace.store, now().id, (mission) => void (mission.state = 'running'))
  const later = again()
  await expect(later.approve(now().id)).rejects.toThrow('Trust this folder first')
  expect(o.runs()).toEqual([])
  workspace_trust.setTrusted(root, true)
  later.goOn()
  await eventually(() => now().state).toBe('done')
})

it('a planner that ends without a plan is no secret; one that hands it in has the user asked', long, async () => {
  const { driver, now, o, asked } = await bench(`done('I looked around')`, [])
  driver.plan(now().id)
  await eventually(() => asked).toEqual(['trouble'])
  expect(now().trouble).toBe('The planner ended without a plan')
  expect(o.runs()[0]!.mission).toEqual({ id: now().id, attempt: null, reviews: false })
  missions.edit(o.workspace.store, now().id, (mission) => void mission.steps.push(step('one')))
  driver.goOn()
  expect(asked).toEqual(['trouble', 'plan'])
})

it('goes from a goal to the merged result: a planner hands in the plan, the user starts it', long, async () => {
  const plan = { steps: [{ id: 'one', title: 'One', brief: 'Make one.', owns: ['one.txt'], checks: ['test -f one.txt'] }] }
  const { root, driver, now, asked, o } = await bench(`
    if (!brief.includes('# Plan: ')) { put('one.txt', 'one'); return void done('one') }
    const id = /cosmo mission plan (m-\\w+)/.exec(brief)[1]
    cosmo(['mission', 'plan', id], ${JSON.stringify(JSON.stringify(plan))})
    cosmo(['mission', 'start', id])
    done('one step')`, [])
  const planner = driver.plan(now().id)
  await eventually(() => asked).toEqual(['plan'])
  await eventually(() => o.run(planner)!.reported).toBe(true)
  expect(now().state, 'an agent cannot start it').toBe('plan')
  await driver.approve(now().id)
  await eventually(() => asked).toEqual(['plan', 'over'])
  expect(fileOn(root, now().branch, 'one.txt')).toBe('one')
})

describe('the session that wrote the plan', long, () => {
  const plans = (...words: string[]): string => `
    const id = /cosmo mission plan (m-\\w+)/.exec(brief)?.[1]
    if (!id) { put(step + '.txt', 'by another'); save(step); return void done('did ' + step) }
    cosmo(['mission', 'plan', id, ...${JSON.stringify(words)}], ${JSON.stringify(JSON.stringify({ steps: [{ id: 'one', brief: 'Make one.' }, { id: 'two', brief: 'Make two.', needs: ['one'] }] }))})
    stop()
    let heard = ''
    typed((line) => {
      heard += line + '\\n'
      if (!line.includes('a clear no is better')) return
      put('heard.txt', heard)
      save('mine')
      done('did it myself')
      stop()
    })`

  it('goes on with the work itself, in the same worktree', async () => {
    const { root, driver, now, o, asked } = await bench(plans('--alone', '--check', 'test -f heard.txt'), [])
    const planner = driver.plan(now().id)
    await eventually(() => asked).toEqual(['plan'])
    await driver.approve(now().id)
    await eventually(() => now().state).toBe('done')
    const { steps: [work], branch } = now()
    expect(o.runs().map(({ id, title, mission }) => [id, title, mission!.attempt])).toEqual([[planner, 'Shop', work!.attempts[0]!.id]])
    expect(work!.attempts[0]).toMatchObject({ by_planner: true, run: planner, runs: [planner], phase: 'merged', report: 'did it myself' })
    expect(fileOn(root, branch, 'heard.txt')).toContain('The user said yes to your plan. Now do all that the goal asks for yourself')
    await eventually(() => work && now().steps[0]!.attempts[0]!.closed).toBe(true)
    expect(git(root, 'worktree', 'list').split('\n'), 'only the mission’s own is left').toHaveLength(2)
  })

  it('does the first of several steps; another agent does the next', async () => {
    const { root, driver, now, o, asked } = await bench(plans('--file', '-'), [])
    const planner = driver.plan(now().id)
    await eventually(() => asked).toEqual(['plan'])
    await driver.approve(now().id)
    await eventually(() => now().state).toBe('done')
    expect(now().steps.map(({ attempts: [attempt] }) => attempt!.run === planner)).toEqual([true, false])
    expect([o.runs().length, fileOn(root, now().branch, 'heard.txt').includes('You do the step `one`'), fileOn(root, now().branch, 'two.txt')]).toEqual([2, true, 'by another'])
  })

  it('goes, with its worktree and branch, when the user chooses somebody else', async () => {
    const { root, driver, now, o, asked } = await bench(plans('--alone'), [])
    const planner = driver.plan(now().id)
    await eventually(() => asked).toEqual(['plan'])
    missions.edit(o.workspace.store, now().id, (mission) => void (mission.seat = { ...mission.seat, model: 'another' }))
    await driver.approve(now().id)
    await eventually(() => now().state).toBe('done')
    const [attempt] = now().steps[0]!.attempts
    expect([attempt!.run === planner, fileOn(root, now().branch, 'Shop.txt')]).toEqual([false, 'by another'])
    await eventually(() => git(root, 'branch', '--format=%(refname:short)').split('\n').filter((name) => name.includes('plan'))).toEqual([])
    expect(fs.existsSync(o.run(planner)!.cwd)).toBe(false)
  })
})

it('takes a mission away with all it made, and keeps the branch', long, async () => {
  const { root, driver, now, o } = await bench(`put('one.txt', 'one'); done('one')`, [step('one')])
  await driver.approve(now().id)
  await eventually(() => now().state).toBe('done')
  const { id, branch } = now()
  await driver.remove(id)
  expect([missions.get(o.workspace.store, id), o.runs(), git(root, 'worktree', 'list').split('\n').length]).toEqual([null, [], 1])
  expect(fileOn(root, branch, 'one.txt')).toBe('one')
  expect(AppConfig.worktreeBase(AppConfig.default())).toBeTruthy()
  commit(root, 'goes on')
})

it('works in the folder of the repository that is the project: agents, checks and merges', long, async () => {
  const checks = ['test -f page.txt']
  const { root, driver, now, o, asked } = await bench(
    `put(step + '.txt', step); save(step); done(step)`, [step('one', { checks }), step('two', { checks, needs: ['one'] })], {}, 60_000, 'packages/web'
  )
  const top = path.dirname(path.dirname(root))
  await driver.approve(now().id)
  await eventually(() => asked).toEqual(['over'])
  const { id, branch, state } = now()
  expect(state).toBe('done')
  for (const name of ['one', 'two']) expect(fileOn(top, branch, `packages/web/${name}.txt`)).toBe(name)
  expect(git(top, 'status', '--porcelain', '-uall')).toBe('')
  await driver.deliver(id)
  expect(fs.readFileSync(path.join(root, 'two.txt'), 'utf8')).toBe('two')
  await driver.remove(id)
  expect(git(top, 'worktree', 'list').split('\n')).toHaveLength(1)
  expect(o.runs()).toEqual([])
})
