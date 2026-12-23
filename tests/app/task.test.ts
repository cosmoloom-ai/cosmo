import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'

const start = (t: TestApp, project: string, title: string, prompt: string) =>
  t.page.evaluate(async ([root, title, prompt]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
  }, [path.join(t.home, project), title, prompt] as const)

it('talks with an agent: what it did, what it asks, and what the user says next', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } },
    programs: {
      claude: claude(`heard(async (text) => {
        if (text.startsWith('Slow')) { await wait(2500); say('That took a while.'); return void await endTurn() }
        if (!text.includes('discount')) { say('You said: ' + text); return void await endTurn() }
        used('Read', { file_path: 'src/cart.ts' }, 'export const total = 0')
        used('Grep', { pattern: 'subtotal' }, '3 matches')
        used('Edit', { file_path: path.join(process.cwd(), 'src/cart.ts'), old_string: 'total = 0', new_string: 'total = 1' }, 'ok')
        say('Codes now apply at checkout. I kept the rules in one module:\\n\\n- [src/cart.ts:1](src/cart.ts#L1) knows *percentage* and *fixed* codes.\\n- \`subtotal()\` takes an optional discount.\\n\\n\`\`\`ts\\nexport const total = 1\\n\`\`\`')
        const yes = await permission('npm test -- cart')
        say(yes ? 'All 12 tests passed.' : 'I did not run them.')
        await endTurn()
      })`)
    }
  })
  const { page } = t
  await start(t, 'shop', 'Discount codes at checkout', 'Customers should be able to use a discount code at checkout.')
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Discount codes/ }).click()
  const chat = page.getByRole('log', { name: 'Discount codes at checkout' })
  await chat.getByText('Codes now apply at checkout').waitFor({ timeout: 20_000 })
  await page.getByText('Claude Code wants to run a command').waitFor()
  // What answers it lies beside its name, not on it.
  const row = page.getByRole('navigation', { name: 'Tasks' }).locator('[data-status]').first()
  await row.hover()
  const [title, allow] = [await row.locator('b').boundingBox(), await row.getByRole('button', { name: 'Allow' }).boundingBox()]
  expect(title!.x + title!.width).toBeLessThanOrEqual(allow!.x)
  await t.shot('task-asks')

  // Work is one line until it is opened, and each step shows what came of it.
  await chat.getByRole('button', { name: /Worked/ }).click()
  await chat.getByRole('button', { name: /Searched/ }).click()
  await chat.getByText('3 matches').waitFor()
  await t.shot('task-steps')

  await page.getByRole('button', { name: 'Allow Y' }).click()
  await chat.getByText('All 12 tests passed.').waitFor()
  await page.getByText('Claude Code wants to run a command').waitFor({ state: 'detached' })

  // A message; one while the agent works waits in the queue and can be changed.
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await box.fill('Slow one, please')
  await box.press('Enter')
  await chat.getByText('Slow one, please').waitFor()
  await box.fill('And then this')
  await box.press('Enter')
  const queued = page.getByText('And then this')
  await queued.waitFor()
  await t.shot('task-queue')
  // With a scroll bar too, the talk stands exactly over the box one writes in.
  const edges = await page.evaluate(() => {
    const [text, write] = [document.querySelector('[role=log] [data-index] > div')!, document.querySelector('[role=textbox], textarea')!.closest('[class*=box]')!].map((one) => one.getBoundingClientRect())
    return { left: Math.round(text!.left - write!.left), right: Math.round(text!.right - write!.right) }
  })
  expect(edges).toEqual({ left: 0, right: 0 })
  await queued.hover()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  expect(await box.inputValue()).toBe('And then this')
  await box.fill('And then that')
  await box.press('Enter')
  await chat.getByText('You said: And then that').waitFor({ timeout: 10_000 })

  // The arrow brings back what was said; Esc and typing on leave it to the user.
  await box.press('ArrowUp')
  expect(await box.inputValue()).toBe('And then that')
  await box.fill('')

  // Files by their name.
  await box.pressSequentially('Look at @car')
  await page.getByRole('listbox', { name: 'Files and folders' }).getByRole('option', { name: /cart\.ts/ }).waitFor()
  await t.shot('task-mention')
  await box.press('Enter')
  expect(await box.inputValue()).toBe('Look at @src/cart.ts ')

  // What was written stays while the user is elsewhere.
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Discount codes/ }).click()
  expect(await box.inputValue()).toBe('Look at @src/cart.ts ')
  expect(t.errors).toEqual([])
}, 60_000)
