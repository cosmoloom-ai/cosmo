import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { call, git, repository } from './git_tools'
import { launch, MOD, type TestApp } from './harness'

const CART = `import { listPrice, type Item } from './price'

export interface Totals {
  subtotal: number
  shipping: number
}

/** What the customer pays. */
export function subtotal(items: Item[]): number {
  return items.reduce((sum, item) => sum + listPrice(item), 0)
}

export function shipping(items: Item[]): number {
  return items.length > 3 ? 0 : 490
}

export function total(items: Item[]): number {
  return subtotal(items) + shipping(items)
}

/** For the receipt. */
export function lines(items: Item[]): string[] {
  return items.map((item) => item.name + ': ' + listPrice(item))
}
`
const NEW_CART = CART
  .replace("import { listPrice, type Item } from './price'", "import { applyDiscount, type Discount } from './discounts'\nimport { listPrice, type Item } from './price'")
  .replace('subtotal(items: Item[]): number {\n  return items.reduce((sum, item) => sum + listPrice(item), 0)', 'subtotal(items: Item[], discount?: Discount): number {\n  const sum = items.reduce((sum, item) => sum + listPrice(item), 0)\n  return discount ? applyDiscount(sum, discount) : sum')
  .replace("item.name + ': ' + listPrice(item)", '`${item.name}: ${listPrice(item)}`')
const FILES = { 'src/cart.ts': CART, 'src/price.ts': 'export interface Item { name: string; price: number }\nexport const listPrice = (item: Item) => item.price\n' }

const open = async (t: TestApp, title: string): Promise<void> => {
  await t.page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: new RegExp(title) }).click()
}
/** As a person does: a message ignores clicks right after it came. */
const undo = async ({ page }: TestApp): Promise<void> => {
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Undo' }).click()
}
const agent = claude(`heard(async (text) => {
  if (text.includes('notes')) say('I will change that. ' + text.split('\\n').at(-1))
  else {
    fs.writeFileSync('src/cart.ts', ${JSON.stringify(NEW_CART)})
    fs.writeFileSync('src/discounts.ts', 'export interface Discount { percent: number }\\nexport const applyDiscount = (sum: number, { percent }: Discount) => Math.round(sum * (1 - percent / 100))\\n')
    fs.mkdirSync('tests', { recursive: true })
    fs.writeFileSync('tests/cart.test.ts', "it('takes ten percent off', () => {})\\n")
    used('Edit', { file_path: path.join(process.cwd(), 'src/cart.ts'), old_string: 'a', new_string: 'b' }, 'ok')
    say('Codes apply at checkout now.')
  }
  await endTurn()
})`)

it('leads from what an agent changed to a commit and on', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES }, prefs: { changes_open: true }, programs: { claude: agent },
    prepare: (home) => repository(path.join(home, 'shop'), { remote: true })
  })
  const { page, home } = t
  page.setDefaultTimeout(8000)
  const shop = path.join(home, 'shop')
  await call(t, 'sessions.start', shop, { title: 'Discount codes at checkout', prompt: 'Add discount codes.', placement: 'main', plain: true })
  await open(t, 'Discount codes')
  const panel = page.getByRole('region', { name: 'Changes' })
  await panel.getByRole('button', { name: 'Commit 3 files' }).waitFor({ timeout: 20_000 })
  const files = panel.getByRole('listbox', { name: 'Changes' })
  expect(await files.getByRole('option').count()).toBe(3)
  await panel.locator('code', { hasText: 'applyDiscount(sum, discount)' }).waitFor()
  await t.shot('review-panel')

  // One change into the commit, another one thrown away and brought back.
  await panel.locator('code', { hasText: 'const sum = items.reduce' }).hover()
  await panel.getByRole('button', { name: 'Stage', exact: true }).first().click()
  await panel.getByText('Goes into the commit').waitFor()
  await panel.getByRole('button', { name: 'Commit 1 file' }).waitFor()
  expect(git(shop, 'diff', '--cached')).toContain('+  const sum')
  expect(git(shop, 'diff', '--cached')).not.toContain('import { applyDiscount')
  await t.shot('review-staged')
  await files.getByRole('option', { name: 'src/cart.ts' }).last().click()
  await panel.locator('code', { hasText: '${item.name}' }).hover()
  await panel.getByRole('button', { name: 'Discard', exact: true }).first().click()
  await page.getByText('Lines discarded').waitFor()
  expect(fs.readFileSync(path.join(shop, 'src/cart.ts'), 'utf8')).toContain("item.name + ': '")
  await undo(t)
  await expect.poll(() => fs.readFileSync(path.join(shop, 'src/cart.ts'), 'utf8')).toBe(NEW_CART)

  // A note on a line goes to the agent.
  await panel.locator('[data-row] > span', { hasText: /^1$/ }).first().click()
  const box = panel.getByRole('textbox', { name: 'Add note' })
  await box.fill('Keep the imports sorted')
  await t.shot('review-note')
  await box.press(`${MOD}+Enter`)
  await panel.getByText('1 note for the agent').waitFor()
  await panel.getByRole('button', { name: 'Send 1 note' }).click()
  await page.getByRole('log').getByText('I will change that.').waitFor({ timeout: 15_000 })
  await panel.getByText('1 note with the agent').waitFor()

  // All of it, with the task's name as the message; and back.
  await files.getByRole('button', { name: 'Unstage all' }).click({ force: true })
  await panel.getByRole('button', { name: 'Commit 3 files' }).click()
  await page.getByText('3 files committed').waitFor()
  expect(git(shop, 'log', '-1', '--format=%s')).toBe('Discount codes at checkout')
  await panel.getByRole('button', { name: 'Push 1 commit' }).waitFor()
  await t.shot('review-push')
  await undo(t)
  await panel.getByRole('button', { name: 'Commit 3 files' }).waitFor()
  expect(git(shop, 'log', '-1', '--format=%s')).toBe('Start the shop')
  await panel.getByRole('button', { name: 'Commit 3 files' }).click()
  await panel.getByRole('button', { name: 'Push 1 commit' }).click()
  await page.getByText('Pushed to origin/main').waitFor()
  await panel.getByText('Nothing changed yet').waitFor()
  await t.shot('review-empty')
  expect(git(shop, 'status', '-sb')).toBe('## main...origin/main')

  // The same to somebody new, who works there as well from then on.
  await panel.getByRole('button', { name: /^Review notes/ }).click()
  await page.getByRole('menuitem', { name: 'Send notes to' }).hover()
  await t.shot('review-notes-to')
  await page.getByRole('menuitem', { name: 'New agent' }).click()
  await page.getByText('Notes sent to the agent').waitFor()
  await page.getByText('Review notes', { exact: true }).first().waitFor()
  await t.shot('review-notes-new')
  expect(t.errors).toEqual([])
})
