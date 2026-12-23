import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'

const start = (t: TestApp, title: string, prompt: string) =>
  t.page.evaluate(async ([root, title, prompt]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
  }, [path.join(t.home, 'shop'), title, prompt] as const)

const open = (t: TestApp, title: string) => t.page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: new RegExp(title) }).click()

/** Answers with a diagram, starts a helper of its own, and works until it is stopped when it is told to be slow. */
const TALKS = claude(`
  let stopped = false, stop = () => {}
  process.stdin.on('data', (data) => { if (String(data) === '\\x1b') { stopped = true; stop() } })
  heard(async (text) => {
    if (text.startsWith('Slow')) {
      if (!stopped) await new Promise((done) => { stop = done })
      stopped = false
      // Claude tells of this end in its record only.
      return void record('user', [{ type: 'text', text: '[Request interrupted by user]' }])
    }
    if (text.includes('routes')) {
      const id = 'toolu_' + randomUUID(), own = path.join(file.replace(/\\.jsonl$/, ''), 'subagents')
      fs.mkdirSync(own, { recursive: true })
      record('assistant', [{ type: 'tool_use', id, name: 'Agent', input: { description: 'Find the routes', prompt: 'Find every route', subagent_type: 'Explore' } }])
      fs.writeFileSync(path.join(own, 'agent-a1.meta.json'), JSON.stringify({ description: 'Find the routes', agentType: 'Explore', toolUseId: id }))
      const line = (type, content) => fs.appendFileSync(path.join(own, 'agent-a1.jsonl'), JSON.stringify({ type, uuid: randomUUID(), isSidechain: true, timestamp: new Date().toISOString(), message: { role: type, content } }) + '\\n')
      line('user', 'Find every route')
      line('assistant', [{ type: 'tool_use', id: 'toolu_g', name: 'Grep', input: { pattern: 'router.get' } }])
      line('user', [{ type: 'tool_result', tool_use_id: 'toolu_g', content: '4 matches' }])
      line('assistant', [{ type: 'text', text: 'There are **four** routes, all in \`src/routes.ts\`.' }])
      record('user', [{ type: 'tool_result', tool_use_id: id, content: 'four routes' }])
      say('An order goes through three services:\\n\\n\`\`\`mermaid\\nflowchart LR\\n  shop[Shop] --> cart[Cart]\\n  cart -->|total| pay[Payment]\\n  pay --> mail[Mail]\\n\`\`\`\\n\\nThe payment is the slow one.')
      return void await endTurn()
    }
    if (text.includes('Say hello.')) { say('Hello there.'); return void await endTurn() }
    say('You said: ' + text.replaceAll('\\n', ' / '))
    await endTurn()
  })`)

it('shows what an answer is made of, and lets the user answer to a part of it', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } }, programs: { claude: TALKS, codex: 'setInterval(() => {}, 1000)' } })
  const { page } = t
  await start(t, 'Follow an order', 'Follow an order through its routes.')
  await open(t, 'Follow an order')
  const chat = page.getByRole('log', { name: 'Follow an order' })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })

  // A diagram is drawn; its text is a click away.
  await chat.getByRole('img', { name: 'Diagram' }).waitFor({ timeout: 20_000 })
  await chat.getByText('Payment', { exact: true }).waitFor()
  await t.shot('chat-diagram')
  await chat.getByRole('button', { name: 'Show code' }).click()
  await chat.getByText('flowchart LR').waitFor()
  await chat.getByRole('button', { name: 'Show diagram' }).click()

  // What the agent's own helper did.
  await chat.getByRole('button', { name: /Worked/ }).click()
  await chat.getByRole('button', { name: 'View', exact: true }).click()
  const helper = page.getByRole('region', { name: 'Find the routes' })
  await helper.getByText('all in').waitFor()
  await helper.getByRole('button', { name: /Worked/ }).click()
  await helper.getByRole('button', { name: /Searched/ }).click()
  await helper.getByText('4 matches').waitFor()
  await t.shot('chat-helper')
  await page.keyboard.press('Escape')
  await helper.waitFor({ state: 'detached' })

  // An answer to a message, and one to the words that are selected.
  await chat.getByText('The payment is the slow one.').hover()
  await chat.getByRole('button', { name: 'Reply' }).last().click()
  expect(await box.evaluate((element) => element === document.activeElement)).toBe(true)
  await box.pressSequentially('Why is it slow?')
  await t.shot('chat-reply')
  await box.press('Enter')
  await chat.locator('blockquote', { hasText: 'An order goes through' }).waitFor()
  await chat.getByText('You said: > An order').waitFor({ timeout: 10_000 })
  await chat.getByText('The payment is the slow one.').first().selectText()
  await chat.getByText('The payment is the slow one.').first().click({ button: 'right' })
  await t.shot('chat-message-menu')
  await page.getByRole('menuitem', { name: 'Add to chat' }).click()
  expect(await box.inputValue()).toBe('> The payment is the slow one.\n\n')
  await box.fill('')

  // Its cost, and how it looks.
  await page.getByRole('button', { name: /Context window/ }).click()
  await page.getByText('This conversation so far').waitFor()
  await t.shot('chat-context')
  await page.keyboard.press('Escape')
  await page.locator('header').getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Chat appearance' }).click()
  await page.getByRole('menuitem', { name: 'Larger' }).click()
  await t.shot('chat-look')
  await page.getByRole('menuitemradio', { name: 'Wide' }).click()
  await expect.poll(() => chat.evaluate((element) => [element.style.getPropertyValue('--chat-size'), element.style.getPropertyValue('--chat-width')])).toEqual(['15px', '960px'])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await t.shotOther('chat')
  expect(t.errors).toEqual([])
}, 60_000)

it('stops a turn, keeps what waits, and hands the talk to another agent', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, programs: { claude: TALKS, codex: 'setInterval(() => {}, 1000)' } })
  const { page } = t
  await start(t, 'Tidy up', 'Say hello.')
  await open(t, 'Tidy up')
  const chat = page.getByRole('log', { name: 'Tidy up' })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await chat.getByText('Hello there.').waitFor({ timeout: 20_000 })

  await page.locator('header').getByText('Ready', { exact: true }).waitFor()
  await box.fill('Slow one')
  await box.press('Enter')
  await chat.getByText('Slow one').waitFor()
  const stop = page.getByRole('button', { name: 'Stop this turn' })
  await stop.waitFor()
  // While something is written the button sends it.
  await box.fill('First')
  await stop.waitFor({ state: 'detached' })
  await box.press('Enter')
  await box.fill('Second')
  await box.press('Enter')
  await page.getByRole('button', { name: 'Send all' }).waitFor()
  await t.shot('chat-stop')
  await box.press('Escape')
  await page.getByText('Paused: the last turn did not finish').waitFor({ timeout: 10_000 })
  await chat.getByText('Interrupted', { exact: true }).waitFor()
  // Without a repository there are no changes; what they would need is a click away.
  await page.getByText('Not a git repository').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Changes' }).click()
  await page.getByText('Not a git repository').waitFor()
  await page.getByRole('button', { name: 'Changes' }).click()
  expect(await page.getByText('First', { exact: true }).count()).toBe(1)
  await page.getByRole('button', { name: 'Resume' }).click()
  // They go in together, and are shown once.
  await chat.getByText('You said: First / / Second').waitFor({ timeout: 10_000 })
  expect(await chat.getByText('First', { exact: false }).count()).toBe(2)

  await page.locator('header').getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Hand off to agent' }).click()
  await t.shot('chat-hand-off')
  await page.getByRole('menuitem', { name: 'Codex' }).click()
  await page.getByRole('log', { name: 'Handoff: Tidy up' }).waitFor({ timeout: 10_000 })
  expect(t.errors).toEqual([])
}, 60_000)

/** Has to be signed in at first, then is on a usage limit, then says the same error over and over. */
const STUCK = claude(`
  const known = path.join(process.env.COSMO_HOME_DIR, 'signed-in')
  heard(async (text) => {
    if (!fs.existsSync(known)) {
      fs.writeFileSync(known, '')
      return void await hook({ hook_event_name: 'StopFailure', error: 'authentication_failed', last_assistant_message: 'Not logged in · Please run /login' })
    }
    if (text.startsWith('Much')) { say('You\\u2019ve hit your session limit · resets 3pm'); return void await endTurn() }
    if (text.startsWith('Loop')) {
      for (let i = 0; i < 8; i++) process.stdout.write('\\r\\nError: connect ECONNREFUSED, try ' + i)
      return void await new Promise(() => {})
    }
    say('You said: ' + text)
    await endTurn()
  })`)

it('says why an agent does not go on, and what can be done', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, programs: { claude: STUCK },
    prepare: (home) => fs.writeFileSync(path.join(home, 'config/accounts.json'), JSON.stringify({ list: [{ id: 'acct_1', provider: 'claude', label: 'Work', added: 1 }], active: {}, auto_switch: false }))
  })
  const { page } = t
  await start(t, 'Count stock', 'Count the stock.')
  await open(t, 'Count stock')
  const chat = page.getByRole('log', { name: 'Count stock' })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })

  // It goes on where it stopped once the user has signed in.
  const bar = (text: string) => page.getByRole('status').filter({ hasText: text })
  await bar('has to be signed in').waitFor({ timeout: 20_000 })
  await t.shot('chat-signed-out')
  await bar('has to be signed in').getByRole('button', { name: 'Try again' }).click()
  await chat.getByText(/^You said: /).waitFor({ timeout: 10_000 })
  await bar('has to be signed in').waitFor({ state: 'detached' })

  // On a limit messages wait, and another account can take over.
  await box.fill('Much work')
  await box.press('Enter')
  await bar('Continues by itself at').waitFor({ timeout: 10_000 })
  await box.fill('And this')
  await box.press('Enter')
  await page.getByText('Sent once the usage limit is over').waitFor()
  await bar('Continues by itself at').getByRole('button', { name: 'Other account' }).click()
  await page.getByText('Work', { exact: true }).waitFor()
  await t.shot('chat-limit')
  await page.keyboard.press('Escape')
  await bar('Continues by itself at').getByRole('button', { name: "Don't continue" }).click()
  await bar('Your messages wait').getByRole('button', { name: 'Resume' }).click()
  await chat.getByText('You said: And this').waitFor({ timeout: 10_000 })

  await box.fill('Loop')
  await box.press('Enter')
  await bar('same error keeps repeating').waitFor({ timeout: 15_000 })
  await t.shot('chat-stalled')
  await bar('same error keeps repeating').getByRole('button', { name: 'Open terminal' }).click()
  // It opens in the talk, over the message box, and goes when it is closed.
  const terminal = page.getByTestId('agent-terminal')
  await terminal.locator('[data-testid=terminal][data-ready]').waitFor()
  await t.shot('chat-terminal')
  expect(await box.isVisible()).toBe(true)
  await terminal.getByRole('button', { name: 'Close' }).click()
  await terminal.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
}, 90_000)

/** Writes a request that begins so into a file, and loses the first message that is to be lost. */
const WRITES = claude(`
  let lost = false
  heard(async (text) => {
    if (text.startsWith('Write')) fs.writeFileSync('notes.txt', text.split('\\n')[0])
    say('You said: ' + text.split('\\n')[0])
    await endTurn()
  }, (text) => text.startsWith('Lost') && !lost && (lost = true))`)

it('sends again what got lost, shows what went with a message, and goes back to it with the files', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'notes.txt': 'empty\n' } }, programs: { claude: WRITES },
    prepare: (home) => ['init -q -b main', 'add -A', '-c user.name=T -c user.email=t@example.com commit -qm one'].forEach((line) => execFileSync('git', line.split(' '), { cwd: path.join(home, 'shop') }))
  })
  const { page } = t
  const notes = path.join(t.home, 'shop/notes.txt')
  await start(t, 'Keep notes', 'Say hello.')
  await open(t, 'Keep notes')
  const chat = page.getByRole('log', { name: 'Keep notes' })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  const isReady = () => page.locator('header').getByText('Ready', { exact: true }).waitFor()
  await chat.getByText('You said:').waitFor({ timeout: 20_000 })
  await isReady()

  await box.fill('Lost and found')
  await box.press('Enter')
  // An agent may be slow to begin: it has 15 seconds to show the message.
  await chat.getByText('The agent has not shown that it got this').waitFor({ timeout: 25_000 })
  await t.shot('chat-lost')
  await chat.getByRole('button', { name: 'Send again' }).click()
  await chat.getByText('You said: Lost and found').waitFor({ timeout: 10_000 })
  expect(await chat.getByText('Lost and found', { exact: true }).count()).toBe(1)
  await isReady()

  // A pasted picture and a note on code go with it, and are shown as what they are.
  await box.evaluate(async (element) => {
    const canvas = new OffscreenCanvas(320, 200), pen = canvas.getContext('2d')!
    pen.fillStyle = '#4f7cff'
    pen.fillRect(0, 0, 320, 200)
    const data = new DataTransfer()
    data.items.add(new File([await canvas.convertToBlob()], 'shot.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await page.getByRole('button', { name: 'Remove image' }).waitFor()
  await box.fill('Write two\n\nFile: src/cart.ts\nLines: 3-5\nUser comment: "Round this"')
  await t.shot('chat-attached')
  await box.press('Enter')
  await chat.getByText('You said: Write two').waitFor({ timeout: 10_000 })
  expect(fs.readFileSync(notes, 'utf8')).toBe('Write two')
  await chat.getByText('Round this', { exact: true }).waitFor()
  await chat.getByRole('button', { name: /cart\.ts/ }).waitFor()
  await t.shot('chat-sent')
  await chat.getByRole('button', { name: /\.png$/ }).click()
  await page.getByRole('dialog').getByRole('img').waitFor()
  await page.keyboard.press('Escape')
  await isReady()

  // Back to before it: the message stands in the box again with its picture, and the file is as it was.
  await chat.getByText('Round this', { exact: true }).hover()
  await chat.getByRole('button', { name: 'Rewind to here' }).last().click()
  const ask = page.getByRole('dialog', { name: 'Rewind to this message?' })
  await ask.getByRole('checkbox').click()
  await t.shot('chat-rewind')
  await ask.getByRole('button', { name: 'Rewind' }).click()
  await chat.getByText('You said: Write two').waitFor({ state: 'detached', timeout: 10_000 })
  await expect.poll(() => fs.readFileSync(notes, 'utf8')).toBe('empty\n')
  await expect.poll(() => box.inputValue()).toMatch(/^Write two\n\nFile: src\/cart\.ts/)
  await page.getByRole('button', { name: 'Remove image' }).waitFor()
  await chat.getByText('You said: Lost and found').waitFor()
  expect(t.errors).toEqual([])
}, 60_000)
