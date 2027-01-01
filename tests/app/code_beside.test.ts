import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { FILES, prepareShop } from './code_project'
import { launch, MOD, type TestApp } from './harness'

const start = (more: Parameters<typeof launch>[0] = {}): Promise<TestApp> => launch({ trusted: true, projects: { shop: FILES }, prepare: prepareShop, ...more })
const openCode = async ({ page }: TestApp): Promise<void> => {
  await page.getByRole('navigation').getByRole('button', { name: /^(Code|Kod)/ }).first().click()
  await page.getByTestId('file-tree').waitFor()
}
const row = ({ page }: TestApp, file: string) => page.locator(`[data-testid="file-row"][data-path="${file}"]`)
const tab = ({ page }: TestApp, name: string) => page.getByTestId('code-tab').filter({ hasText: name })
const sides = ({ page }: TestApp) => page.getByTestId('code-side')
const text = (t: TestApp, side: number) => sides(t).nth(side).locator('.cm-content')
const paths = (t: TestApp): Promise<string[]> => sides(t).getByTestId('file-path').evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.tip!))
const disk = ({ home }: TestApp, file: string): string => fs.readFileSync(path.join(home, 'shop', file), 'utf8')
const soon = <T>(ask: () => T | Promise<T>) => expect.poll(ask, { timeout: 8000 })
const choose = async ({ page }: TestApp, name: string): Promise<void> => {
  const item = page.getByRole('menuitem', { name })
  await item.waitFor()
  // A menu takes no click in the moment it opens.
  await page.waitForTimeout(150)
  await item.click()
}
const beside = async (t: TestApp, file: string): Promise<void> => {
  await row(t, file).click({ button: 'right' })
  await choose(t, 'Open beside')
}
const quickly = async ({ page }: TestApp, name: string, keys: string): Promise<void> => {
  await page.keyboard.press(`${MOD}+p`)
  await page.getByTestId('quick-open').fill(name)
  await page.getByTestId('quick-open-row').filter({ hasText: name }).first().waitFor()
  await page.keyboard.press(keys)
}
const widths = (t: TestApp): Promise<number[]> => sides(t).evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().width)))

it('shows two files beside each other, each with its own place, and a line between them that stays where it was put', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await row(t, 'src').click()
  await row(t, 'src/cart.ts').dblclick()
  await text(t, 0).waitFor()
  await beside(t, 'src/price.ts')
  await soon(() => paths(t)).toEqual(['src/cart.ts', 'src/price.ts'])
  expect(await widths(t).then(([a, b]) => Math.abs(a! - b!))).toBeLessThanOrEqual(2)
  // What was opened beside is worked in.
  await page.keyboard.type('// prices\n')
  await soon(() => text(t, 1).innerText()).toContain('// prices')
  expect(await text(t, 0).innerText()).not.toContain('// prices')
  await t.shot('beside')
  await t.shotOther('beside')

  // A key goes to the other one and back.
  const keyboardIn = (): Promise<number> => sides(t).evaluateAll((all) => all.findIndex((one) => one.contains(document.activeElement)))
  for (const [key, side] of [['ArrowLeft', 0], ['ArrowRight', 1]] as const) {
    await page.keyboard.press(process.platform === 'darwin' ? `Meta+Alt+${key}` : `Alt+${key}`)
    await soon(keyboardIn).toBe(side)
  }

  // From the tree a file comes on the side that is worked in, and the other one stays: also when it was only looked at.
  await text(t, 0).click()
  await row(t, 'src/discounts.ts').click()
  await soon(() => paths(t)).toEqual(['src/discounts.ts', 'src/price.ts'])
  await tab(t, 'price.ts').click()
  await row(t, 'src/checkout').click()
  await row(t, 'src/checkout/pay.ts').click()
  await soon(() => paths(t)).toEqual(['src/discounts.ts', 'src/checkout/pay.ts'])
  await soon(() => page.getByTestId('code-tab').allInnerTexts()).toHaveLength(4)

  // The keys are for the side that is worked in: closing gives its room to the other one.
  await text(t, 1).click()
  await page.keyboard.press(`${MOD}+w`)
  await soon(() => paths(t)).toEqual(['src/discounts.ts'])
  await page.keyboard.press(`${MOD}+p`)
  await page.getByTestId('quick-open').fill('cart.ts')
  await page.getByTestId('quick-open-row').filter({ hasText: 'cart.ts' }).first().waitFor()
  await t.shot('beside-quick')
  await page.keyboard.press(`${MOD}+Enter`)
  await soon(() => paths(t)).toEqual(['src/discounts.ts', 'src/cart.ts'])
  await tab(t, 'price.ts').click({ button: 'right' })
  await choose(t, 'Open beside')
  // With two already it takes the place of the one that is not worked in.
  await soon(() => paths(t)).toEqual(['src/price.ts', 'src/cart.ts'])

  const line = page.getByRole('separator', { name: 'Width of the two files' })
  const at = (await line.boundingBox())!
  await page.mouse.move(at.x, at.y + 300)
  await page.mouse.down()
  await page.mouse.move(at.x + 80, at.y + 300, { steps: 4 })
  await page.mouse.move(at.x + 160, at.y + 300, { steps: 4 })
  await page.mouse.up()
  await soon(() => widths(t).then(([left, right]) => left! - right!)).toBeGreaterThan(300)
  const [left] = await widths(t)
  await line.press('ArrowLeft')
  await soon(async () => (await widths(t))[0]).toBe(left! - 16)
  await page.waitForTimeout(700)
  await t.quit()

  await using again = await launch({ home: t.home, trusted: true })
  await openCode(again)
  await soon(() => paths(again)).toEqual(['src/price.ts', 'src/cart.ts'])
  await soon(async () => (await widths(again))[0]).toBe(left! - 16)
  await sides(again).nth(0).getByTestId('close-side').click()
  await soon(() => paths(again)).toEqual(['src/cart.ts'])
  // Its tab is still there.
  expect(await tab(again, 'price.ts').count()).toBe(1)
  // The keys of the page work on.
  await again.page.keyboard.press(`${MOD}+w`)
  await soon(() => tab(again, 'cart.ts').count()).toBe(0)
  expect([...t.errors, ...again.errors]).toEqual([])
})

it('keeps one text for a file that is on both sides: one undo, one save, and nothing is lost when a side closes', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await row(t, 'src').click()
  await row(t, 'src/cart.ts').dblclick()
  await text(t, 0).waitFor()
  const before = disk(t, 'src/cart.ts')
  await tab(t, 'cart.ts').click({ button: 'right' })
  await choose(t, 'Open beside')
  await soon(() => paths(t)).toEqual(['src/cart.ts', 'src/cart.ts'])
  await text(t, 1).waitFor()

  // The left one at the top, the right one at the end.
  await text(t, 0).click()
  await page.keyboard.press(`${MOD}+${process.platform === 'darwin' ? 'ArrowUp' : 'Home'}`)
  await page.keyboard.type('// left')
  await text(t, 1).click()
  await page.keyboard.press(`${MOD}+${process.platform === 'darwin' ? 'ArrowDown' : 'End'}`)
  await page.keyboard.type('// right')
  for (const side of [0, 1]) await soon(() => text(t, side).innerText()).toMatch(/\/\/ left[\s\S]*\/\/ right/)
  // Each has its own cursor.
  const cursors = await sides(t).getByTestId('cursor').allInnerTexts()
  expect(cursors[0]).not.toBe(cursors[1])
  await t.shot('beside-same')
  await page.keyboard.press(`${MOD}+s`)
  await soon(() => disk(t, 'src/cart.ts')).toMatch(/^\/\/ left[\s\S]*\/\/ right\n?$/)
  await soon(() => page.getByTestId('unsaved').count()).toBe(0)
  // What another program writes comes on both sides.
  fs.appendFileSync(path.join(t.home, 'shop', 'src/cart.ts'), '\n// from outside\n')
  for (const side of [0, 1]) await soon(() => text(t, side).innerText()).toContain('// from outside')

  // Undoing in the left one takes back what came last, though that was not in the left one; then its own.
  await text(t, 0).click()
  await page.keyboard.press(`${MOD}+z`)
  await soon(() => text(t, 1).innerText()).not.toContain('// from outside')
  await page.keyboard.press(`${MOD}+z`)
  await soon(() => text(t, 1).innerText()).not.toContain('// right')
  expect(await text(t, 1).innerText()).toContain('// left')
  await page.keyboard.press(`${MOD}+z`)
  await soon(() => text(t, 1).innerText()).not.toContain('// left')
  await page.keyboard.press(`${MOD}+Shift+z`)
  await soon(() => text(t, 1).innerText()).toContain('// left')

  // Text that is not saved stays when the side it was typed in closes, with its undo steps.
  await page.keyboard.type(' kept')
  await sides(t).nth(0).getByTestId('close-side').click()
  await soon(() => sides(t).count()).toBe(1)
  await soon(() => text(t, 0).innerText()).toContain('// left kept')
  await text(t, 0).click()
  for (let i = 0; i < 5; i++) await page.keyboard.press(`${MOD}+z`)
  await soon(() => text(t, 0).innerText()).not.toContain('// left')
  await page.keyboard.press(`${MOD}+s`)
  await soon(() => disk(t, 'src/cart.ts').trimEnd()).toBe(before.trimEnd())
  expect(await page.getByTestId('disk-banner').count()).toBe(0)
  expect(t.errors).toEqual([])
})

it('shows a page beside its text, and in a narrow window one of the two with a switch', async () => {
  await using t = await start({ config: { theme: 'light' } })
  const { page } = t
  await openCode(t)
  await quickly(t, 'checkout.md', 'Enter')
  await page.getByTestId('markdown').waitFor()
  await quickly(t, 'checkout.md', `${MOD}+Enter`)
  // The page is at the left, its text at the right.
  await text(t, 1).waitFor()
  expect(await sides(t).nth(0).getByTestId('markdown').count()).toBe(1)
  await page.keyboard.type('# Beside\n\n')
  await soon(() => sides(t).nth(0).getByTestId('markdown').innerText()).toContain('Beside')
  await t.shot('beside-page')

  await quickly(t, 'price.ts', 'Enter')
  await soon(() => paths(t)).toEqual(['docs/checkout.md', 'src/price.ts'])
  await page.keyboard.type('// not saved ')
  const resize = (width: number) => t.app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setContentSize(width, 700), width)
  await resize(900)
  await soon(() => paths(t)).toEqual(['src/price.ts'])
  const switched = page.getByRole('radiogroup', { name: 'The two open files' })
  expect(await switched.getByRole('radio', { name: 'price.ts' }).getAttribute('aria-checked')).toBe('true')
  await t.shot('beside-narrow')
  await switched.getByRole('radio', { name: 'checkout.md' }).click()
  await soon(() => paths(t)).toEqual(['docs/checkout.md'])
  await switched.getByRole('radio', { name: 'price.ts' }).click()
  await soon(() => text(t, 0).innerText()).toContain('// not saved')
  await resize(1440)
  await soon(() => paths(t)).toEqual(['docs/checkout.md', 'src/price.ts'])
  await soon(() => text(t, 1).innerText()).toContain('// not saved')
  expect(t.errors).toEqual([])
})
