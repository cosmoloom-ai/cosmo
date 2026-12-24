import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { call } from './git_tools'
import { launch, type TestApp } from './harness'
import { soon } from './menu_kit'

// What the talk with an agent offers beside the usual: each thing once, as a person reaches it.

const start = (t: TestApp, title: string, prompt: string): Promise<string> => call(t, 'sessions.start', path.join(t.home, 'shop'), { title, prompt, placement: 'main' })
const open = ({ page }: TestApp, title: string) => page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: new RegExp(title) }).click()

/** Thinks, writes a plan, works until it is stopped when it is told to be slow, or shows a question of its own terminal. */
const AGENT = claude(`
  let stopped = false, stop = () => {}
  process.stdin.on('data', (data) => { if (String(data) === '\\x1b') { stopped = true; stop() } })
  heard(async (text) => {
    if (text.startsWith('Slow')) {
      process.stdout.write('\\x1b[2J\\x1b[H✻ Thinking… (3s · esc to interrupt)\\r\\n\\r\\n> ')
      if (!stopped) await new Promise((done) => { stop = done })
      stopped = false
      process.stdout.write('\\x1b[2J\\x1b[H> ')
      return void record('user', [{ type: 'text', text: '[Request interrupted by user]' }])
    }
    if (text.includes('plan')) {
      record('assistant', [{ type: 'thinking', thinking: 'The cart comes first.\\nThen the payment.', signature: 'x' }], { model: 'claude-opus-5-6' })
      const todos = (at) => ['Read the cart', 'Change the total', 'Run the tests'].map((content, i) => ({ content, activeForm: content, status: i < at ? 'completed' : i === at ? 'in_progress' : 'pending' }))
      used('TodoWrite', { todos: todos(1) }, 'ok')
      say('One of **three** is done.')
      return void await endTurn()
    }
    if (text.includes('sign in')) {
      process.stdout.write('\\x1b[2J\\x1b[H  MCP server tickets requests your input\\r\\n\\r\\n❯ Accept\\r\\n  Decline\\r\\n')
      return void await new Promise(() => {})
    }
    say('You said: ' + text)
    await endTurn()
  })`)

it('shows the plan and the thoughts of an agent, copies what it said, and forks from there', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, programs: { claude: AGENT } })
  const { page } = t
  await start(t, 'Order total', 'Make a plan first.')
  await open(t, 'Order total')
  const chat = page.getByRole('log', { name: 'Order total' })
  await chat.getByText('is done.').waitFor({ timeout: 20_000 })
  // Above the box: where it is; on a click all of it.
  const strip = page.getByRole('button', { name: /Change the total/ })
  await strip.waitFor()
  await t.shot('chat-plan')
  await strip.click()
  await page.getByText('Run the tests').first().waitFor()
  await t.shot('chat-plan-open')
  await strip.click()
  await chat.getByRole('button', { name: /Worked/ }).click()
  await chat.getByRole('button', { name: /Thought/ }).click()
  await chat.getByText('Then the payment.').waitFor()
  await chat.getByRole('button', { name: /^Plan/ }).click()
  await chat.getByText('Read the cart').first().waitFor()
  await t.shot('chat-thoughts')

  await chat.getByText('is done.').hover()
  await chat.getByRole('button', { name: 'Copy message' }).last().click()
  await soon(() => t.copied()).toBe('One of **three** is done.')

  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await box.focus()
  await box.press('Shift+Tab')
  // Claude Code in its terminal cannot change it in the middle: it says from when on.
  await chat.getByText('cannot switch to plan while it runs').waitFor()
  await page.getByText('Plans only').waitFor()
  await t.shot('chat-access')

  await chat.getByText('is done.').hover()
  await chat.getByRole('button', { name: 'Fork from this response' }).last().click()
  await page.getByText('Forked from "Order total"').waitFor()
  await soon(() => page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Order total/ }).count()).toBe(2)
  await t.shot('chat-forked')
  expect(t.errors).toEqual([])
}, 60_000)

it('changes, orders and takes back what waits for the agent', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, programs: { claude: AGENT } })
  const { page } = t
  await start(t, 'Tidy up', 'Say hello.')
  await open(t, 'Tidy up')
  const chat = page.getByRole('log', { name: 'Tidy up' })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await chat.getByText('You said').waitFor({ timeout: 20_000 })
  const say = async (text: string): Promise<void> => {
    await box.fill(text)
    await box.press('Enter')
  }
  // What is written before a turn is over, or before the next one began, goes along with the next.
  await page.getByRole('button', { name: 'Stop this turn' }).waitFor({ state: 'detached', timeout: 20_000 })
  await say('Slow one')
  await page.getByRole('main').getByText('Thinking…').waitFor({ timeout: 20_000 })
  for (const text of ['First', 'Second', 'Third']) await say(text)
  const waiting = () => page.evaluate(() => [...document.querySelectorAll('[aria-label="Move up"]')].map((button) => button.closest('div')!.textContent))
  await soon(async () => (await waiting()).length).toBe(3)
  await t.shot('chat-queue')
  await page.getByText('Third', { exact: true }).hover()
  await page.getByRole('button', { name: 'Move up' }).last().click()
  await soon(async () => (await waiting()).map((text) => /First|Second|Third/.exec(text!)![0])).toEqual(['First', 'Third', 'Second'])
  // The keyboard reaches them without the pointer.
  await page.getByRole('button', { name: 'Edit', exact: true }).first().focus()
  await page.keyboard.press('Enter')
  await page.getByText('Editing a queued message').waitFor()
  expect(await box.inputValue()).toBe('First')
  await t.shot('chat-queue-edit')
  await box.press('Escape')
  await page.getByText('Editing a queued message').waitFor({ state: 'detached' })
  expect(await box.inputValue()).toBe('')
  await page.getByText('First', { exact: true }).hover()
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
  await box.fill('First of all')
  await box.press('Enter')
  await soon(async () => (await waiting())[0]).toContain('First of all')
  await page.getByText('Second', { exact: true }).hover()
  await page.getByRole('button', { name: 'Delete', exact: true }).nth(2).click()
  await soon(async () => (await waiting()).length).toBe(2)
  await box.press('Escape')
  await page.getByRole('button', { name: 'Resume' }).click()
  await chat.getByText('You said: First of all / / Third').or(chat.getByText(/You said: First of all[^]*Third/)).first().waitFor({ timeout: 10_000 })
  expect(t.errors).toEqual([])
}, 60_000)

it('says when an agent waits at something only its terminal shows', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, programs: { claude: AGENT } })
  const { page } = t
  await start(t, 'Tidy up', 'Please sign in.')
  await open(t, 'Tidy up')
  await page.getByText('Claude Code needs you in its terminal').waitFor({ timeout: 20_000 })
  await t.shot('chat-needs-terminal')
  await page.getByRole('button', { name: 'Open terminal' }).click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await t.shot('chat-its-terminal')
  expect(t.errors).toEqual([])
}, 60_000)

it('gives back what could not be sent, and an edit that came too late', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, programs: { claude: AGENT } })
  const { page } = t
  const id = await start(t, 'Tidy up', 'Slow one')
  await open(t, 'Tidy up')
  const chat = page.getByRole('log', { name: 'Tidy up' })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await page.getByRole('main').getByText('Thinking…').waitFor({ timeout: 20_000 })

  // There is no answer yet to fork from: the words stay in the box, and the reason is said.
  await box.click()
  await page.keyboard.type('/fork')
  await page.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: /^\/fork/ }).waitFor()
  await box.press('Enter')
  await page.getByText('Not sent').waitFor()
  await t.shot('chat-not-sent')
  await soon(() => box.inputValue()).toBe('/fork')

  // What waited went to the agent while it was being changed: the change is not lost.
  await box.fill('First')
  await box.press('Enter')
  await page.getByText('First', { exact: true }).hover()
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
  await box.fill('First of all')
  await call(t, 'sessions.interrupt', { root: path.join(t.home, 'shop'), id })
  await page.getByRole('button', { name: 'Resume' }).click()
  await chat.getByText('You said: First').waitFor({ timeout: 20_000 })
  await t.shot('chat-edit-late')
  await soon(() => box.inputValue()).toBe('First of all')
  await box.press('Enter')
  await page.getByText('That message was sent while you were editing it').waitFor()
  await soon(() => box.inputValue()).toBe('First of all')
  expect(t.errors).toEqual([])
}, 60_000)
