import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { claude } from './agents'
import { FILES, prepareShop } from './code_project'
import { launch, MOD, type TestApp } from './harness'

const start = (more: Parameters<typeof launch>[0] = {}): Promise<TestApp> => launch({ trusted: true, projects: { shop: FILES }, prepare: prepareShop, ...more })
const openCode = async ({ page }: TestApp): Promise<void> => {
  await page.getByRole('navigation').getByRole('button', { name: /^(Code|Kod)/ }).first().click()
  await page.getByTestId('file-tree').waitFor()
}
const row = ({ page }: TestApp, file: string) => page.locator(`[data-testid="file-row"][data-path="${file}"]`)
const tab = ({ page }: TestApp, name: string) => page.getByTestId('code-tab').filter({ hasText: name })
const editor = ({ page }: TestApp) => page.getByTestId('code-editor').locator('.cm-content')
/** What the file holds on the disk. */
const disk = ({ home }: TestApp, file: string): string => fs.readFileSync(path.join(home, 'shop', file), 'utf8')
const put = ({ home }: TestApp, file: string, text: string): void => fs.writeFileSync(path.join(home, 'shop', file), text)
const has = ({ home }: TestApp, file: string): boolean => fs.existsSync(path.join(home, 'shop', file))
/** `expect.poll` that also waits on a busy machine. */
const soon = <T>(ask: () => T | Promise<T>) => expect.poll(ask, { timeout: 8000 })
const until = (check: () => unknown): Promise<unknown> => vi.waitFor(check, { timeout: 8000, interval: 50 })
const goToLine = async ({ page }: TestApp, line: number): Promise<void> => {
  await page.getByTestId('cursor').click()
  await page.getByRole('textbox', { name: 'Go to line' }).and(page.locator(':focus')).fill(String(line))
  await page.keyboard.press('Enter')
}
/** Undo in the note at the corner. A note takes no click right after it came. */
const undo = ({ page }: TestApp, check: () => void): Promise<unknown> => until(async () => {
  await page.getByRole('button', { name: 'Undo' }).click({ timeout: 500 }).catch(() => {})
  check()
})

it('has the project\'s files in a tree, to open, make, name, move and delete', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await t.shot('code-empty')
  await row(t, 'src').click()
  // What git knows: changed, new and gone, up to the folders.
  await soon(() => row(t, 'src/cart.ts').getAttribute('data-letter')).toBe('M')
  expect(await row(t, 'src/discounts.ts').getAttribute('data-letter')).toBe('U')
  expect(await row(t, 'tests').getAttribute('data-letter')).toBe('D')
  expect(await row(t, 'dist').getAttribute('data-ignored')).toBe('true')

  // One click looks at a file, the next takes its place; a double click keeps it.
  await row(t, 'src/cart.ts').click()
  await row(t, 'src/price.ts').click()
  await soon(() => page.getByTestId('code-tab').allInnerTexts()).toEqual(['price.ts'])
  await row(t, 'src/price.ts').dblclick()
  await row(t, 'src/cart.ts').click()
  await soon(() => page.getByTestId('code-tab').allInnerTexts()).toEqual(['price.ts', 'cart.ts'])
  await t.shot('code-editor')
  // The middle button gives a file a tab of its own: the one that was only looked at stays, and the next look does not take the new one's place.
  await row(t, 'src/discounts.ts').click({ button: 'middle' })
  await soon(() => page.getByTestId('code-tab').allInnerTexts()).toEqual(['price.ts', 'cart.ts', 'discounts.ts'])
  await soon(() => tab(t, 'discounts.ts').getAttribute('aria-selected')).toBe('true')
  await row(t, 'package.json').click()
  await soon(() => page.getByTestId('code-tab').allInnerTexts()).toEqual(['price.ts', 'package.json', 'discounts.ts'])
  await tab(t, 'discounts.ts').click({ button: 'middle' })
  await row(t, 'src/cart.ts').click()
  await soon(() => page.getByTestId('code-tab').allInnerTexts()).toEqual(['price.ts', 'cart.ts'])

  // All of it by keyboard.
  await page.getByTestId('file-tree').focus()
  await page.keyboard.press('Home')
  await page.keyboard.type('docs')
  await page.keyboard.press('ArrowRight')
  await row(t, 'docs/flow.mmd').waitFor()
  await page.keyboard.press('ArrowRight')
  expect(await row(t, 'docs/img').getAttribute('aria-selected')).toBe('true')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await soon(() => row(t, 'docs/flow.mmd').count()).toBe(0)

  // A new file with the folders it names, then another name for it.
  await row(t, 'src/checkout').click()
  await page.getByTestId('new-file').click()
  await page.keyboard.type('gift/card.ts')
  await t.shot('code-new-file')
  await page.keyboard.press('Enter')
  await until(() => expect(has(t, 'src/checkout/gift/card.ts')).toBe(true))
  await tab(t, 'card.ts').waitFor()
  await row(t, 'src/checkout/gift/card.ts').click()
  await page.getByTestId('file-tree').press('F2')
  await page.getByTestId('name-field').waitFor()
  await page.keyboard.type('voucher')
  await page.keyboard.press('Enter')
  await until(() => expect(has(t, 'src/checkout/gift/voucher.ts')).toBe(true))
  // The open tab goes with it.
  await tab(t, 'voucher.ts').waitFor()

  // A name that is taken is refused while it is written.
  await row(t, 'src/checkout/gift/voucher.ts').click()
  await page.getByTestId('new-file').click()
  await page.keyboard.type('voucher.ts')
  await soon(() => page.getByTestId('name-field').getAttribute('aria-invalid')).toBe('true')
  await page.keyboard.press('Escape')
  // The rows under it move up as it goes.
  await page.getByTestId('name-field').waitFor({ state: 'detached' })

  // Dragged into another folder, and back with Undo.
  await row(t, 'src/checkout/gift/voucher.ts').dragTo(row(t, 'data'))
  await until(() => expect(has(t, 'data/voucher.ts')).toBe(true))
  await t.shot('code-moved')
  await undo(t, () => expect(has(t, 'src/checkout/gift/voucher.ts')).toBe(true))

  // To the trash and back.
  put(t, 'src/checkout/gift/voucher.ts', 'kept\n')
  await row(t, 'src/checkout/gift/voucher.ts').click()
  await page.getByTestId('file-tree').press(process.platform === 'darwin' ? 'Meta+Backspace' : 'Delete')
  await until(() => expect(has(t, 'src/checkout/gift/voucher.ts')).toBe(false))
  await soon(() => tab(t, 'voucher.ts').count()).toBe(0)
  expect(fs.readdirSync(path.join(t.home, '.local/share/Trash/files'))).toEqual(['voucher.ts'])
  await undo(t, () => expect(disk(t, 'src/checkout/gift/voucher.ts')).toBe('kept\n'))

  // The menu of a file.
  await row(t, 'src/price.ts').click({ button: 'right' })
  await t.shot('code-file-menu')
  await page.getByRole('menuitem', { name: 'Duplicate' }).click()
  await until(() => expect(has(t, 'src/price copy.ts')).toBe(true))
  await row(t, 'src/price.ts').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy relative path' }).click()
  await soon(() => t.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('src/price.ts')

  // What others make shows without asking, and what git ignores can be left out.
  put(t, 'src/refund.ts', 'export {}\n')
  await row(t, 'src/refund.ts').waitFor()
  await page.getByTestId('tree-more').click()
  await page.getByRole('menuitemradio', { name: 'Show files git ignores' }).click()
  await soon(() => row(t, 'dist').count()).toBe(0)
  expect(t.errors).toEqual([])
})

it('saves what is written, and never over what somebody else wrote (E1, E2)', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await row(t, 'src').click()
  await row(t, 'src/price.ts').dblclick()
  await editor(t).waitFor()
  await soon(() => page.evaluate(() => document.activeElement?.classList.contains('cm-content'))).toBe(true)
  await page.keyboard.press(`${MOD}+ArrowDown`)
  if (process.platform !== 'darwin') await page.keyboard.press('Control+End')
  await page.keyboard.type('// mine')
  await until(() => expect(disk(t, 'src/price.ts')).toMatch(/\/\/ mine$/))

  // Another program changes another line while one here is being written: both stay.
  await page.keyboard.type(' too')
  put(t, 'src/price.ts', FILES['src/price.ts']!.replace('without discounts', 'with taxes') + '// mine')
  await until(() => expect(disk(t, 'src/price.ts')).toBe(FILES['src/price.ts']!.replace('without discounts', 'with taxes') + '// mine too'))
  await soon(() => editor(t).innerText()).toContain('with taxes')

  // The same line: nothing is written until the user says which.
  await page.keyboard.type(' and more')
  put(t, 'src/price.ts', FILES['src/price.ts']! + '// theirs')
  await page.getByTestId('disk-banner').waitFor()
  expect(disk(t, 'src/price.ts')).toBe(FILES['src/price.ts']! + '// theirs')
  await page.getByRole('button', { name: 'Compare' }).click()
  await t.shot('code-changed-on-disk')
  await page.getByRole('button', { name: 'Hide comparison' }).click()

  // The app ends and starts again: the text that was not saved is there, and the disk is as they left it.
  await page.waitForTimeout(300)
  await t.quit()
  expect(disk(t, 'src/price.ts')).toBe(FILES['src/price.ts']! + '// theirs')
  await using again = await launch({ projects: { shop: FILES }, home: t.home })
  await openCode(again)
  await soon(() => editor(again).innerText()).toContain('// mine too and more')
  await again.page.getByTestId('disk-banner').waitFor()
  await again.page.getByRole('button', { name: 'Merge' }).click()
  await again.page.getByTestId('conflict-bar').waitFor()
  await again.shot('code-conflict')
  await again.page.getByRole('button', { name: 'Accept both' }).click()
  await until(() => expect(disk(again, 'src/price.ts')).toContain('// mine too and more\n// theirs'))
  expect([...t.errors, ...again.errors]).toEqual([])
})

it('opens files by name and finds and replaces text in all of them (E8)', async () => {
  await using t = await start()
  const { page } = t
  // From anywhere, also before Code was ever open.
  await page.keyboard.press(`${MOD}+p`)
  await page.getByTestId('quick-open').waitFor()
  await soon(() => page.getByTestId('quick-open-row').count()).toBeGreaterThan(8)
  await page.keyboard.type('chpay')
  await soon(() => page.getByTestId('quick-open-row').first().innerText()).toContain('pay.ts')
  await t.shot('code-quick-open')
  await page.keyboard.press('Enter')
  await tab(t, 'pay.ts').waitFor()
  await page.keyboard.press(`${MOD}+p`)
  await soon(() => page.getByTestId('quick-open-row').count()).toBeGreaterThan(8)
  // At once, before the list follows: nothing of the old one opens.
  await page.keyboard.type('cart.ts:16')
  await page.keyboard.press('Enter')
  await tab(t, 'cart.ts').waitFor()
  await soon(() => page.getByTestId('cursor').innerText()).toBe('Ln 16, Col 1')

  await page.keyboard.press(`${MOD}+Shift+f`)
  await page.getByTestId('search-text').waitFor()
  await page.keyboard.type('listPrice')
  await soon(() => page.getByTestId('search-status').innerText()).toBe('4 results in 2 files')
  await t.shot('code-search')
  await page.getByTestId('search-match').nth(1).click()
  await soon(() => page.getByTestId('cursor').innerText()).toMatch(/9 selected|Ln 1[67]/)
  // Not the text that is being changed elsewhere, nor what git ignores.
  await page.getByRole('button', { name: 'Replace', exact: true }).first().click()
  await page.getByTestId('search-replace').fill('priceOf')
  await t.shot('code-replace')
  await page.getByRole('button', { name: 'Replace all' }).click()
  await until(() => expect(disk(t, 'src/cart.ts').match(/priceOf/g)).toHaveLength(3))
  // The files are written one after the other.
  await until(() => expect(disk(t, 'src/price.ts')).toContain('export const priceOf'))
  await soon(() => editor(t).innerText()).toContain('priceOf')
  await undo(t, () => expect(disk(t, 'src/cart.ts')).not.toContain('priceOf'))
  await soon(() => editor(t).innerText()).toContain('listPrice')
  expect(t.errors).toEqual([])
})

it('edits: find and replace, lines, marks against git, who wrote a line, and lines for an agent', async () => {
  await using t = await start({ programs: { claude: claude(`heard(async (text) => { say('Heard: ' + text.replaceAll('\\n', ' | ')); await endTurn() })`) } })
  const { page } = t
  await openCode(t)
  await row(t, 'src').click()
  await row(t, 'src/cart.ts').dblclick()
  await editor(t).click()

  await page.keyboard.press(`${MOD}+f`)
  await page.getByTestId('find-panel').waitFor()
  await page.keyboard.type('subtotal')
  await soon(() => page.getByTestId('find-panel').innerText()).toContain('1 of 5')
  await t.shot('code-find')
  await page.keyboard.press('Escape')
  await soon(() => page.getByTestId('find-panel').count()).toBe(0)

  // Go to a line, then who changed it.
  await goToLine(t, 24)
  await soon(() => page.getByTestId('cursor').innerText()).toBe('Ln 24, Col 1')
  await page.getByTestId('file-more').click()
  await page.getByRole('menuitemradio', { name: 'Show who changed the line' }).click()
  await soon(() => page.getByTestId('blame').innerText()).toMatch(/Ada, .*Start the shop/)
  await t.shot('code-blame')
  await goToLine(t, disk(t, 'src/cart.ts').split('\n').findIndex((line) => line.includes('discount?: number')) + 1)
  await soon(() => page.getByTestId('blame').innerText()).toBe('You, not committed yet')

  // The marks beside the lines show what was there, and bring it back.
  await page.locator('.cm-mark-changed').first().click()
  await t.shot('code-change')
  await page.getByRole('button', { name: 'Revert' }).click()
  await until(() => expect(disk(t, 'src/cart.ts')).toContain('const SHIPPING = 490'))

  // What is not committed, as a diff.
  await page.getByRole('radio', { name: 'Diff' }).click()
  await page.getByText('discount?: number').waitFor()
  await t.shot('code-diff')
  await page.getByRole('radio', { name: 'File', exact: true }).click()

  // Without an agent the lines start a task; with one they are sent to it.
  await editor(t).click()
  await goToLine(t, 15)
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await page.getByTestId('send-selection').click()
  await page.getByTestId('send-box').waitFor()
  await page.keyboard.type('Round this down')
  await t.shot('code-send')
  await page.getByTestId('send-box').getByRole('button', { name: 'New task' }).last().click()
  await soon(() => page.getByRole('dialog').getByRole('textbox').first().inputValue().catch(() => page.getByRole('dialog').innerText())).toContain('Round this down')
  await page.keyboard.press('Escape')
  expect(t.errors).toEqual([])
})

it('gives the keyboard over at once: what is typed after a shortcut never lands in the text (E1)', async () => {
  await using t = await start({ programs: { claude: claude('') } })
  const { page } = t
  const before = disk(t, 'src/price.ts')
  await openCode(t)
  await row(t, 'src').click()
  await row(t, 'src/price.ts').dblclick()
  // All of the text is selected: a letter that reached it would take its place.
  const all = async (): Promise<void> => {
    await editor(t).click()
    await page.keyboard.press(`${MOD}+a`)
  }
  const typed = async (keys: string, text: string): Promise<string> => {
    await all()
    await page.keyboard.press(keys)
    await page.keyboard.type(text)
    const value = await page.evaluate(() => (document.activeElement as HTMLInputElement).value)
    await page.keyboard.press('Escape')
    return value
  }
  expect(await typed(`${MOD}+f`, 'price')).toBe('price')
  expect(await typed('Control+g', '12')).toBe('12')
  expect(await typed('Alt+Enter', 'look at this')).toBe('look at this')
  expect(await typed(`${MOD}+p`, 'cart')).toBe('cart')
  expect(await typed(`${MOD}+Shift+f`, 'total')).toBe('total')
  expect(await editor(t).innerText()).toContain('export interface Item')
  expect(disk(t, 'src/price.ts')).toBe(before)
  expect(t.errors).toEqual([])
})

it('sends lines and a marked picture to an agent that is at work in the project', async () => {
  await using t = await start({ programs: { claude: claude(`heard(async (text) => { say('Heard: ' + text.replaceAll('\\n', ' | ')); await endTurn() })`) } })
  const { page } = t
  await page.evaluate(async (root) => {
    const result = await window.cosmo.call('sessions.start', [root, { title: 'Look after the cart', prompt: 'Read the cart.', placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
  }, path.join(t.home, 'shop'))
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Look after the cart/ }).waitFor()
  await openCode(t)
  await row(t, 'src').click()
  await row(t, 'src/cart.ts').dblclick()
  await editor(t).click()
  await goToLine(t, 15)
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Alt+Enter')
  await page.getByTestId('send-to').filter({ hasText: 'Look after the cart' }).waitFor()
  await page.keyboard.type('Round this down')
  await t.shot('code-send-agent')
  await page.keyboard.press('Enter')
  await page.getByText('Sent to Look after the cart').waitFor()
  await t.shot('code-sent')

  // The agent got the place and the words, and answers in its chat.
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Look after the cart/ }).click()
  const chat = page.getByRole('log', { name: 'Look after the cart' })
  await chat.getByText(/Heard: File: src\/cart\.ts \| Lines: 15-16 \| User comment: .Round this down/).waitFor({ timeout: 20_000 })

  // A picture with a pin goes into what is being written to it, to be sent by the user.
  await page.getByRole('navigation').getByRole('button', { name: 'Code' }).first().click()
  await row(t, 'docs').click()
  await row(t, 'docs/img').click()
  await row(t, 'docs/img/the shop.png').click()
  await page.getByTestId('file-view').getByRole('button', { name: 'Annotate' }).click()
  await page.getByRole('menuitem', { name: /Look after the cart/ }).click()
  await page.getByRole('dialog').locator('img').click({ position: { x: 60, y: 40 } })
  await page.keyboard.type('This roof is crooked')
  await page.getByRole('button', { name: 'Add to message' }).click()
  await soon(() => page.getByRole('textbox', { name: 'Message to Claude Code' }).inputValue()).toBe('1. This roof is crooked')
  await page.getByRole('button', { name: /^Annotate: annotated-.*\.png/ }).waitFor()
  await t.shot('code-picture-to-agent')
  expect(t.errors).toEqual([])
})
