import fs from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { call, git, repository, write } from './git_tools'
import { launch, type TestApp } from './harness'

/** A picture of one colour. */
function png(width: number, height: number, [red, green, blue]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const line = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [red, green, blue]).flat())])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => line)))), chunk('IEND', Buffer.alloc(0))])
}

const CART = Array.from({ length: 60 }, (_, i) => `export const line${i + 1} = ${i + 1}`).join('\n') + '\n'
const showGit = ({ page }: TestApp): Promise<void> => page.getByTestId('place-git').click()

it('shows pictures, renamed and binary files, and two sides beside each other', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': CART, 'docs/old name.md': '# Shop\n\nOpen all day.\n' } },
    prepare: (home) => {
      const dir = path.join(home, 'shop')
      write(dir, { 'art/logo.png': png(160, 90, [200, 80, 40]), 'art/şekil.png': png(40, 40, [20, 20, 20]), 'data.bin': Buffer.from([0, 1, 2, 3, 0, 5]) })
      repository(dir)
      write(dir, { 'art/logo.png': png(200, 90, [40, 120, 200]), 'data.bin': Buffer.from([0, 9, 9, 9, 0, 5]), 'src/cart.ts': CART.replace('line30 = 30', 'line30 = 31').replace('line58 = 58\n', 'line58 = 58\nexport const more = 1\n') })
      git(dir, 'mv', 'docs/old name.md', 'docs/new name.md')
      fs.rmSync(path.join(dir, 'art/şekil.png'))
    }
  })
  const { page } = t
  await showGit(t)
  const files = page.getByRole('listbox', { name: 'Changes' })
  await files.getByRole('option', { name: 'art/logo.png' }).click()
  await page.getByText('160 × 90').waitFor()
  await page.getByText('200 × 90').waitFor()
  await t.shot('review-picture')
  await page.getByRole('radio', { name: 'Swipe' }).or(page.getByText('Swipe', { exact: true })).first().click()
  await page.getByRole('slider', { name: 'Swipe' }).fill('30')
  await t.shot('review-picture-swipe')
  await files.getByRole('option', { name: 'art/şekil.png' }).click()
  await page.getByText('40 × 40').waitFor()
  await files.getByRole('option', { name: 'docs/new name.md' }).click()
  await page.getByText('Moved here from docs/old name.md').waitFor()
  await files.getByRole('option', { name: 'data.bin' }).click()
  await page.getByText('Not a text file').waitFor()

  // The files under their folders, by keyboard still from one to the next.
  await page.getByRole('region', { name: 'Changes' }).getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Diff options' }).hover()
  await page.getByRole('menuitemradio', { name: 'Files by folder' }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await files.getByText('art', { exact: true }).waitFor()
  await files.getByRole('option', { name: 'src/cart.ts' }).waitFor()
  await t.shot('review-folders')
  await t.shotOther('review-folders')
  await call(t, 'app.setPrefs', { diff: { split: true } })
  await files.getByRole('option', { name: 'src/cart.ts' }).click()
  await page.locator('[data-split]').getByText('line30').first().waitFor()
  await t.shot('review-split')
  // What lies between the changes opens.
  await page.getByRole('button', { name: /unchanged lines/ }).nth(1).click()
  await page.getByText('line45').first().waitFor()
  expect(t.errors).toEqual([])
})

it('leads through a merge that stopped, file by file', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': CART, 'src/price.ts': 'export const price = 1\n', 'zoo.md': 'One\n' } },
    prepare: (home) => {
      const dir = path.join(home, 'shop')
      repository(dir)
      git(dir, 'switch', '-qc', 'other')
      write(dir, { 'zoo.md': 'Two\n', 'src/cart.ts': CART.replace('line30 = 30', 'line30 = 300').replace('line2 = 2\n', 'line2 = 200\n') })
      git(dir, 'rm', '-q', 'src/price.ts')
      git(dir, 'commit', '-qam', 'Other prices')
      git(dir, 'switch', '-q', 'main')
      write(dir, { 'zoo.md': 'Three\n', 'src/cart.ts': CART.replace('line30 = 30', 'line30 = 33').replace('line2 = 2\n', 'line2 = 22\n'), 'src/price.ts': 'export const price = 2\n' })
      git(dir, 'commit', '-qam', 'New prices')
      git(dir, 'config', 'merge.conflictStyle', 'diff3')
      try { git(dir, 'merge', 'other') } catch { /* It stops: both changed the same lines. */ }
    }
  })
  const { page, home } = t
  const dir = path.join(home, 'shop')
  await showGit(t)
  const files = page.getByRole('listbox', { name: 'Changes' })
  // A file that is to have such marks in it can be taken as it is, after a question.
  await files.getByRole('option', { name: 'zoo.md' }).click()
  await page.getByRole('button', { name: 'Mark as resolved' }).click()
  await page.getByRole('dialog').getByText('In 1 place, both versions').waitFor()
  await t.shot('review-anyway')
  await t.shotOther('review-anyway')
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as resolved' }).click()
  await expect.poll(() => git(dir, 'diff', '--name-only', '--diff-filter=U')).toBe('src/cart.ts\nsrc/price.ts')
  await files.getByRole('option', { name: 'src/cart.ts' }).click()
  await page.getByText('2 places to decide').waitFor()
  expect(await page.getByText('Common ancestor').count()).toBe(2)
  await t.shot('review-conflict')
  await t.shotOther('review-conflict')
  await page.getByRole('button', { name: 'Keep this' }).first().click()
  await page.getByText('1 place to decide').waitFor()
  await page.getByRole('button', { name: 'Keep both' }).click()
  await expect.poll(() => git(dir, 'diff', '--name-only', '--diff-filter=U')).toBe('src/price.ts')
  const cart = fs.readFileSync(path.join(dir, 'src/cart.ts'), 'utf8')
  expect(cart).toContain('line2 = 22\n')
  expect(cart).toContain('line30 = 33\nexport const line30 = 300')
  expect(cart).not.toMatch(/^[<=>]{7}/m)
  await files.getByRole('option', { name: 'src/price.ts' }).click()
  await page.getByRole('button', { name: 'Keep file' }).waitFor()
  await t.shot('review-deleted')
  await page.getByRole('button', { name: 'Delete file' }).click()
  await expect.poll(() => git(dir, 'diff', '--name-only', '--diff-filter=U')).toBe('')
  const finish = page.getByRole('button', { name: /Finish|Continue/ })
  await finish.waitFor()
  await t.shot('review-merge-ready')
  await finish.click()
  await expect.poll(() => git(dir, 'log', '-1', '--format=%P').split(' ').length).toBe(2)
  expect(t.errors).toEqual([])
})

it('keeps what was written when a commit is refused, and says why', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': CART } },
    prepare: (home) => {
      const dir = path.join(home, 'shop')
      repository(dir)
      fs.writeFileSync(path.join(dir, '.git/hooks/pre-commit'), '#!/bin/sh\necho "cart.ts: 1 problem: no more than 60 lines" >&2\nexit 1\n', { mode: 0o755 })
      write(dir, { 'src/cart.ts': `${CART}export const more = 1\n` })
    }
  })
  const { page, home } = t
  await showGit(t)
  const message = page.getByRole('textbox', { name: 'Commit message' })
  await message.fill('One more line')
  await page.getByRole('button', { name: 'Commit 1 file' }).click()
  await page.getByRole('alert').getByText('no more than 60 lines').waitFor()
  // A check that says no changes nothing: the lines are still there, and nothing is staged that was not.
  await page.getByText('more = 1').waitFor()
  await expect.poll(() => git(path.join(home, 'shop'), 'diff', '--cached', '--name-only')).toBe('')
  await t.shot('review-refused')
  expect(await message.inputValue()).toBe('One more line')
  expect(git(path.join(home, 'shop'), 'log', '--format=%s')).toBe('Start the shop')
  // Off the page and back: the words are still there.
  await page.getByTestId('place-home').click()
  await showGit(t)
  await expect.poll(() => message.inputValue()).toBe('One more line')
  fs.rmSync(path.join(home, 'shop/.git/hooks/pre-commit'))
  await page.getByRole('button', { name: 'Commit 1 file' }).click()
  await expect.poll(() => git(path.join(home, 'shop'), 'log', '-1', '--format=%s')).toBe('One more line')
  expect(t.errors).toEqual([])
})

it('tells who changed what in a folder that sessions share', async () => {
  const agent = claude(`heard(async (text) => {
    const name = text.includes('prices') ? 'src/price.ts' : 'src/cart.ts'
    const before = fs.readFileSync(name, 'utf8')
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(process.cwd(), name) } })
    fs.writeFileSync(name, before + 'export const by' + (text.includes('prices') ? 'Prices' : 'Cart') + ' = 1\\n')
    await hook({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(process.cwd(), name), old_string: '', new_string: 'x' }, tool_response: {} })
    used('Edit', { file_path: path.join(process.cwd(), name), old_string: 'a', new_string: 'b' }, 'ok')
    say('Done with ' + name)
    await endTurn()
  })`)
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = 1\n', 'src/price.ts': 'export const price = 1\n' } }, programs: { claude: agent }, prepare: (home) => repository(path.join(home, 'shop')) })
  const { page, home } = t
  const shop = path.join(home, 'shop')
  await call(t, 'sessions.start', shop, { title: 'Change the cart', prompt: 'Change the cart.', placement: 'main', plain: true })
  await expect.poll(() => fs.readFileSync(path.join(shop, 'src/cart.ts'), 'utf8'), { timeout: 20_000 }).toContain('byCart')
  await call(t, 'sessions.start', shop, { title: 'Change the prices', prompt: 'Change the prices.', placement: 'main', plain: true })
  await expect.poll(() => fs.readFileSync(path.join(shop, 'src/price.ts'), 'utf8'), { timeout: 20_000 }).toContain('byPrices')
  await showGit(t)
  const files = page.getByRole('listbox', { name: 'Changes' })
  await files.getByRole('option', { name: 'src/price.ts' }).locator('[data-tip="Change the prices"]').waitFor({ timeout: 15_000 })
  await files.getByRole('option', { name: 'src/cart.ts' }).locator('[data-tip="Change the cart"]').waitFor()
  await t.shot('review-shared')
  expect(t.errors).toEqual([])
})
