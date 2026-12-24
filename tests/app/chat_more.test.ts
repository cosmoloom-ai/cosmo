import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'

const start = (t: TestApp, title: string, prompt: string) =>
  t.page.evaluate(async ([root, title, prompt]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
  }, [path.join(t.home, 'shop'), title, prompt] as const)

const open = (t: TestApp, title: string) => t.page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: new RegExp(title) }).click()

/** Rewrites a long file, asks what to do next, and works until it is stopped when it is told to be slow. */
const AGENT = claude(`
  let stopped = false, stop = () => {}
  process.stdin.on('data', (data) => { if (String(data) === '\\x1b') { stopped = true; stop() } })
  heard(async (text) => {
    if (text.startsWith('Slow')) {
      if (!stopped) await new Promise((done) => { stop = done })
      stopped = false
      return void record('user', [{ type: 'text', text: '[Request interrupted by user]' }])
    }
    if (text.includes('Rewrite')) {
      const lines = (word) => Array.from({ length: 50 }, (_, i) => word + ' ' + i).join('\\n')
      used('Edit', { file_path: path.join(process.cwd(), 'src/cart.ts'), old_string: lines('old'), new_string: lines('new') }, 'ok')
      say('The cart is new, see [the cart](src/cart.ts:1).')
      return void await endTurn()
    }
    if (text.includes('Which')) {
      const answer = await cosmo(['ask', '--wait', 'Which one first?\\n- The tests\\n- The docs'])
      say('Then I start with: ' + String(answer).trim())
      return void await endTurn()
    }
    say('You said: ' + text)
    await endTurn()
  })`)

it('answers by number, shows long changes in part, and hands on what an agent said', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'new 0\nnew 1\n' } }, programs: { claude: AGENT } })
  const { page } = t
  await start(t, 'Tidy up', 'Say hello.')
  await start(t, 'New cart', 'Rewrite the cart.')
  await open(t, 'New cart')
  const chat = page.getByRole('log', { name: 'New cart' })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await chat.getByText('The cart is new').waitFor({ timeout: 20_000 })

  // A long change shows its beginning; the rest and the file are a click away.
  await chat.getByRole('button', { name: /Worked/ }).click()
  await chat.getByRole('button', { name: /cart\.ts/ }).first().click()
  await chat.getByText('old 49').waitFor()
  expect(await chat.getByText('new 40', { exact: true }).count()).toBe(0)
  await t.shot('chat-long-diff')
  await t.shotOther('chat-long-diff')
  await chat.getByRole('button', { name: /more lines/ }).click()
  await chat.getByText('new 49', { exact: true }).waitFor()
  await chat.getByRole('button', { name: 'Open', exact: true }).click()
  await page.getByRole('tab', { name: /cart\.ts/ }).waitFor()
  await open(t, 'New cart')

  // A link says where it leads; a selection goes to another agent as a quote.
  await chat.getByRole('link', { name: 'the cart' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Open file/ }).waitFor()
  await t.shot('chat-link-menu')
  await t.shotOther('chat-link-menu')
  await page.keyboard.press('Escape')
  await chat.getByText('The cart is new').selectText()
  await chat.getByText('The cart is new').click({ button: 'right', position: { x: 10, y: 8 } })
  await page.getByRole('menuitem', { name: 'Send to Agent' }).hover()
  await page.getByRole('menuitem', { name: 'Tidy up' }).click()
  // A toast takes no click in its first moment.
  await page.waitForTimeout(600)
  await page.getByRole('status').filter({ hasText: 'Tidy up' }).getByRole('button', { name: 'Open', exact: true }).click()
  await page.getByRole('log', { name: 'Tidy up' }).waitFor()
  await t.shot('chat-sent-to')
  await t.shotOther('chat-sent-to')
  await expect.poll(() => box.inputValue()).toMatch(/^> The cart is new/)
  // The system's own menu in a field: cut, copy, paste.
  await t.app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function () { Object.assign(globalThis, { shownMenu: this.items.filter(({ label }) => label).map(({ label }) => label) }) }
  })
  await box.click({ button: 'right' })
  await expect.poll(() => t.app.evaluate(() => (globalThis as { shownMenu?: string[] }).shownMenu)).toEqual(['Cut', 'Copy', 'Paste', 'Select All'])
  await box.fill('')
  await open(t, 'New cart')

  // The message that is answered to is a click away.
  await chat.getByText('The cart is new').hover()
  await chat.getByRole('button', { name: 'Reply', exact: true }).last().click()
  await page.locator('button[data-tip="Show this message"]').click()
  await box.press('Escape')

  // A question with answers takes their numbers.
  await box.fill('Which one is first?')
  await box.press('Enter')
  await page.getByRole('button', { name: 'The docs 2' }).waitFor({ timeout: 10_000 })
  await t.shot('chat-question')
  await chat.click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('2')
  await page.getByRole('button', { name: 'The docs 2' }).waitFor({ state: 'detached' })
  await t.shot('chat-answered')
  await chat.getByText(/Then I start with: [^]*The docs/).waitFor({ timeout: 10_000 })
  expect(t.errors).toEqual([])
}, 60_000)

it('sends the first waiting message at once from an empty box, and stops a turn with Escape in the talk', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT } })
  const { page } = t
  await start(t, 'Tidy up', 'Say hello.')
  await open(t, 'Tidy up')
  const chat = page.getByRole('log', { name: 'Tidy up' })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await chat.getByText('You said:').waitFor({ timeout: 20_000 })
  await box.fill('Slow one')
  await box.press('Enter')
  await chat.getByText('2 s', { exact: true }).waitFor({ timeout: 10_000 })
  await box.fill('First')
  await box.press('Enter')
  await box.fill('Second')
  await box.press('Enter')
  await page.getByRole('button', { name: 'Send all' }).waitFor()
  // The end stays in view when what waits takes room from it.
  await expect.poll(() => chat.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThan(5)
  await t.shot('chat-working-time')
  await box.press(`${MOD}+Enter`)
  await page.getByRole('button', { name: 'Send all' }).waitFor({ state: 'detached' })
  await chat.getByText('First', { exact: true }).waitFor()

  // Finding is open: Escape closes that, and only the next one ends the turn.
  await page.keyboard.press(`${MOD}+f`)
  await page.getByRole('search').waitFor()
  await chat.click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Escape')
  await page.getByRole('search').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Stop this turn' }).waitFor()
  await page.keyboard.press('Escape')
  await chat.getByText('Interrupted', { exact: true }).waitFor({ timeout: 10_000 })
  await t.shotOther('chat-more')
  expect(t.errors).toEqual([])
}, 60_000)

it('offers commands and files, takes a model of the user, marks a picture, and finds in the talk', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export {}\n', '.claude/commands/ship.md': '---\ndescription: Ships the shop\n---\nShip it.\n' } }, programs: { claude: AGENT },
    config: { providers: [{ kind: 'claude_code', extra_models: Array.from({ length: 14 }, (_, i) => `house-model-${i}`) }] }
  })
  const { page } = t
  await start(t, 'Look around', 'Hello there')
  await open(t, 'Look around')
  const chat = page.getByRole('log', { name: 'Look around' })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await chat.getByText('You said:').waitFor({ timeout: 20_000 })

  // `/`: by keyboard. `@`: by mouse, and it says when there is none.
  await box.click()
  await page.keyboard.type('/shi')
  const commands = page.getByRole('listbox', { name: 'Commands' })
  await commands.getByRole('option', { name: /ship.*Ships the shop/ }).waitFor()
  await t.shot('chat-commands')
  await t.shotOther('chat-commands')
  await page.keyboard.press('Tab')
  // Pressed before the list has followed, it is taken when it has.
  await expect.poll(() => box.inputValue()).toMatch(/^\/ship /)
  await box.fill('')
  await page.keyboard.type('Look at @cart')
  await page.getByRole('listbox', { name: 'Files' }).getByRole('option', { name: /cart\.ts/ }).click()
  expect(await box.inputValue()).toMatch(/^Look at @src\/cart\.ts/)
  await box.fill('')
  // Taken at once, before the list follows: nothing of the old one.
  await page.keyboard.type('Look at @')
  await page.getByRole('listbox', { name: 'Files' }).waitFor()
  await page.keyboard.type('cart')
  await page.keyboard.press('Enter')
  await expect.poll(() => box.inputValue()).toMatch(/^Look at @src\/cart\.ts/)
  await box.fill('')
  await page.keyboard.type('Ask @nobodyhere')
  await page.getByText('No matching files or folders').waitFor()
  // It takes no key but Escape: Enter sends.
  await page.keyboard.press('Enter')
  await chat.getByText('You said: Ask @nobodyhere').waitFor({ timeout: 10_000 })

  await box.evaluate(async (element) => {
    const canvas = new OffscreenCanvas(320, 200), pen = canvas.getContext('2d')!
    pen.fillStyle = '#4f7cff'
    pen.fillRect(0, 0, 320, 200)
    const data = new DataTransfer()
    data.items.add(new File([await canvas.convertToBlob()], 'shot.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  const plain = await page.getByRole('button', { name: /^Annotate: .*\.png/ }).getAttribute('aria-label')
  await page.getByRole('button', { name: /^Annotate: .*\.png/ }).click()
  const marking = page.getByRole('dialog', { name: 'Annotate image' })
  await marking.locator('img').click({ position: { x: 60, y: 40 } })
  await page.keyboard.type('Make this green')
  await t.shot('chat-annotate')
  await t.shotOther('chat-annotate')
  await marking.getByRole('button', { name: 'Add to message' }).click()
  await expect.poll(() => box.inputValue()).toBe('1. Make this green')
  // The marked picture takes the place of the plain one.
  expect(await page.getByRole('button', { name: /^Annotate: .*\.png/ }).getAttribute('aria-label')).not.toBe(plain)
  expect(await page.getByRole('button', { name: 'Remove image' }).count()).toBe(1)
  await box.press('Enter')
  await chat.getByText('You said: 1. Make this green').waitFor({ timeout: 10_000 })

  await page.getByRole('button', { name: 'Model and effort', exact: true }).click()
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search models')
  await t.shot('chat-models')
  await t.shotOther('chat-models')
  await page.getByRole('textbox', { name: 'Search models' }).fill('model-1')
  await page.getByRole('menuitemradio', { name: 'House Model 13' }).waitFor()
  await page.getByRole('textbox', { name: 'Search models' }).fill('my-own-model')
  await t.shot('chat-own-model')
  await page.getByRole('menuitem', { name: 'Use “my-own-model” as the model of Claude Code' }).click()
  await page.getByRole('button', { name: 'Model and effort', exact: true }).getByText('my-own-model').waitFor()
  await chat.getByText('You said: /model my-own-model').waitFor({ timeout: 10_000 })

  // The newest is shown first; Enter goes up, and round again.
  await page.keyboard.press(`${MOD}+f`)
  await page.keyboard.type('you said')
  const search = page.getByRole('search')
  await search.getByText('1 / 4').waitFor()
  await page.keyboard.press('Enter')
  await search.getByText('2 / 4').waitFor()
  await page.keyboard.press('Shift+Enter')
  await search.getByText('1 / 4').waitFor()
  await t.shotOther('chat-find')
  await search.getByRole('textbox').fill('nowhere to be found')
  await search.getByText('No results').waitFor()
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
}, 60_000)
