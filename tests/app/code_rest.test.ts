import path from 'node:path'
import { expect, it } from 'vitest'
import { FILES, prepareShop } from './code_project'
import { call, git } from './git_tools'
import { launch, MOD, type TestApp } from './harness'
import { soon, until } from './menu_kit'

// What is left of the window's frame and of Code: widths that are pulled, results that are folded, and texts too long to be read at once.

const LONG = `# Long\n\n${Array.from({ length: 1500 }, (_, i) => `## Part ${i}\n\nSome words about part ${i}, with **weight** and a [link](small.csv).\n`).join('\n')}`
const start = (): Promise<TestApp> => launch({
  trusted: true, projects: { shop: { ...FILES, 'long.md': LONG, 'small.csv': 'name,price\ntea,3\nkettle,20\n', 'src/one.ts': 'const needle = 1\nconst needles = 2\n', 'src/two.ts': '// needle\n' } }, prepare: prepareShop
})
const openCode = async ({ page }: TestApp): Promise<void> => {
  await page.getByRole('navigation').getByRole('button', { name: /^Code/ }).first().click()
  await page.getByTestId('file-tree').waitFor()
}
const width = async ({ page }: TestApp, selector: string): Promise<number> => Math.round((await page.locator(selector).boundingBox())!.width)
/** Pulls the line with this name to the side. */
async function pull({ page }: TestApp, name: string, by: number): Promise<void> {
  // A page that has just come is still moving into its place.
  await page.waitForTimeout(400)
  const box = (await page.getByRole('separator', { name }).boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + by / 2, y)
  await page.mouse.move(x + by, y)
  await page.mouse.up()
}

it('keeps the widths that are pulled, and takes the usual ones back with a double click', async () => {
  await using t = await start()
  const { page } = t
  const side = 'nav >> nth=0'
  const before = await width(t, side)
  await pull(t, 'Resize sidebar', 60)
  await soon(() => width(t, side)).toBe(before + 60)
  await openCode(t)
  const tree = '[data-testid="file-tree"]'
  const list = await width(t, tree)
  await pull(t, 'Width of the file list', 50)
  await soon(() => width(t, tree)).toBe(list + 50)
  await t.shot('widths')
  await page.reload()
  await openCode(t)
  await soon(() => width(t, side)).toBe(before + 60)
  await soon(() => width(t, tree)).toBe(list + 50)
  await page.getByRole('separator', { name: 'Resize sidebar' }).dblclick()
  await page.getByRole('separator', { name: 'Width of the file list' }).dblclick()
  await soon(() => width(t, side)).toBe(before)
  await soon(() => width(t, tree)).toBe(list)
})

it('folds what was found in a file, and opens it in a tab of its own with the middle button', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await page.keyboard.press(`${MOD}+Shift+f`)
  const panel = page.getByTestId('search-panel')
  await panel.getByRole('textbox').first().fill('needle')
  await panel.getByText('3 results in 2 files').waitFor()
  const file = panel.getByText(/^one\.ts/).first()
  const found = panel.getByText('const needles = 2')
  await found.waitFor()
  await file.click()
  await found.waitFor({ state: 'detached' })
  await t.shot('search-folded')
  await file.click()
  await found.click({ button: 'middle' })
  await panel.getByText('// needle').click({ button: 'middle' })
  await soon(() => page.getByTestId('code-tab').allInnerTexts()).toHaveLength(2)
})

it('reads a long document beside the window’s work, and empties a cell with a key', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await page.locator('[data-testid="file-row"][data-path="long.md"]').click()
  const read = page.getByRole('radio', { name: 'Preview' })
  if (await read.count()) await read.click()
  await page.getByRole('heading', { name: 'Part 0', exact: true }).waitFor()
  await soon(() => page.getByRole('heading', { name: 'Part 1499', exact: true }).count()).toBe(1)
  await t.shot('long-document')
  await page.locator('[data-testid="file-row"][data-path="small.csv"]').click()
  await page.getByText('kettle').click()
  await page.keyboard.press('Delete')
  await until(async () => expect(await page.getByText('kettle').count()).toBe(0))
  await page.keyboard.press(`${MOD}+z`)
  await page.getByText('kettle').waitFor()
})

it('copies the commit that wrote a line', async () => {
  await using t = await start()
  const { page } = t
  await call(t, 'editorSettings.set', { inline_blame: true })
  await openCode(t)
  await page.keyboard.press(`${MOD}+p`)
  await page.getByRole('dialog').getByRole('textbox').fill('one.ts')
  await page.getByRole('option').first().waitFor()
  await page.keyboard.press('Enter')
  await page.getByTestId('blame').click()
  await page.getByText('Commit hash copied').waitFor()
  expect(git(path.join(t.home, 'shop'), 'rev-parse', 'HEAD').trim()).toBe(await t.copied())
})
