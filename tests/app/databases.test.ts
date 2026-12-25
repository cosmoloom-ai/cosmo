import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { launch, type TestApp } from './harness'

/** Sessions with their chats, as Cosmo keeps them. */
function filled({ home }: TestApp, entries: number): void {
  const db = new DatabaseSync(path.join(home, 'shop/.cosmo/runs/sessions.db'), { timeout: 2000 })
  const at = Date.UTC(2026, 11, 24, 9)
  const texts = ['Add discount codes to the cart', 'I read the price rules first.', 'The tests pass.', 'Now the page of the cart.']
  db.exec('BEGIN')
  for (const [i, title] of ['Discount codes', 'Faster search', 'Invoice as PDF'].entries()) {
    const record = { id: `r-${i}`, title, agent: 'claude_code', status: 'done', prompt: 'Please look at every rule. '.repeat(20), files: ['src/cart.ts', 'src/price.ts'] }
    db.prepare('INSERT INTO sessions (id, record, written) VALUES (?, ?, ?)').run(`r-${i}`, JSON.stringify(record), at + i * 3_600_000)
  }
  const add = db.prepare('INSERT INTO entries (session, seq, ts, key, item) VALUES (?, ?, ?, ?, ?)')
  for (let i = 0; i < entries; i++) add.run(1 + (i % 3), i, at + i * 1000, i % 4 ? null : `k-${i}`, JSON.stringify({ type: i % 4 ? 'agent_text' : 'user', text: i === entries - 1 ? 'The very last words' : texts[i % 4] }))
  db.exec('COMMIT')
  db.close()
}

it('shows the tables of the databases, their rows, and the whole of a cell', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} } })
  const { page } = t
  await page.getByRole('radio', { name: 'Usage' }).click()
  await page.getByText('No tokens used yet').waitFor()
  filled(t, 1300)
  await page.getByRole('radio', { name: 'Session DB' }).click()
  const tables = page.getByRole('navigation', { name: 'Session DB' })
  await expect.poll(() => tables.getByRole('button').allInnerTexts()).toEqual([expect.stringMatching(/^entries\s+1,300$/), expect.stringMatching(/^sessions\s+3$/), expect.stringMatching(/^usage\s+0$/)])
  await page.getByText('1,300 rows').waitFor()

  // A long value is shown whole, in lines.
  await tables.getByRole('button', { name: /^sessions/ }).click()
  await page.getByRole('gridcell', { name: /Faster search/ }).click()
  const value = page.getByRole('region', { name: 'record' })
  await expect.poll(() => value.locator('pre').innerText()).toMatch(/^\{\n {2}"id": "r-1",[\s\S]*"src\/price\.ts"\n {2}\]\n\}$/)
  await page.mouse.move(0, 0)
  await t.shot('database')
  await t.shotOther('database')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.getByRole('region', { name: 'written' }).getByText(/Dec 24, 2026/).waitFor()
  await page.getByRole('region', { name: 'written' }).getByRole('button', { name: 'Close' }).click()
  expect(await page.getByRole('region', { name: 'written' }).count()).toBe(0)

  // Sorted by the database, so over all rows and not only those that were read.
  await tables.getByRole('button', { name: /^entries/ }).click()
  await page.getByRole('columnheader', { name: 'seq' }).click()
  await page.getByRole('columnheader', { name: 'seq' }).getByRole('button').click()
  await page.getByRole('gridcell', { name: /The very last words/ }).waitFor()
  await t.shot('database-sorted')

  // More rows come as one scrolls.
  await page.getByRole('columnheader', { name: 'seq' }).getByRole('button').click()
  await page.getByRole('gridcell', { name: /The very last words/ }).waitFor({ state: 'detached' })
  await expect.poll(async () => {
    await page.getByTestId('csv').evaluate((grid) => grid.scrollTo(0, grid.scrollHeight))
    return page.getByRole('gridcell', { name: /The very last words/ }).count()
  }).toBe(1)

  await page.getByPlaceholder('Search in this table').fill('very last')
  await page.getByText('1 row', { exact: true }).waitFor()
  await t.shot('database-found')
  await page.getByPlaceholder('Search in this table').fill('nothing like this')
  await page.getByText('No row has this text').waitFor()
  await tables.getByRole('button', { name: /^usage/ }).click()
  await page.getByText('This table is empty').waitFor()
  await t.shot('database-empty')
  expect(t.errors).toEqual([])
})
