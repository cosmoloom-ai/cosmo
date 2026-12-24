import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { FILES, prepareShop } from './code_project'
import { launch, MOD, type TestApp } from './harness'
import { copy, item, outside, paste, soon, until } from './menu_kit'

// What the menus, tabs and lists of Code do beside writing: each thing once, as a person reaches it.

const NOTES = '# Notes\n\n'
const CONFLICT = 'const a = 1\n<<<<<<< HEAD\nconst b = 2\n=======\nconst b = 3\n>>>>>>> other\nconst c = 4\n<<<<<<< HEAD\nconst d = 5\n=======\nconst d = 6\n>>>>>>> other\n'
const HTML = '# Shop\n\n<p align="center"><img src="docs/img/the shop.png" width="120" alt="A shop front"></p>\n\n<details open><summary>More</summary>\n\nInside it.\n\n</details>\n\n~~old~~ and <kbd>Ctrl</kbd>\n\n- [x] done\n- [ ] open\n\n<script>window.bad = 1</script>\n'
const start = (more: Parameters<typeof launch>[0] = {}): Promise<TestApp> => launch({
  trusted: true, projects: { shop: { ...FILES, 'notes.md': NOTES, 'merge.ts': CONFLICT, 'page.md': HTML, 'small.csv': 'name,price\ntea,3\nkettle,20\n' } }, prepare: prepareShop, ...more
})
const row = ({ page }: TestApp, file: string) => page.locator(`[data-testid="file-row"][data-path="${file}"]`)
const tab = ({ page }: TestApp, name: string) => page.getByTestId('code-tab').filter({ hasText: name })
const tabs = ({ page }: TestApp): Promise<string[]> => page.getByTestId('code-tab').allInnerTexts()
const editor = ({ page }: TestApp) => page.getByTestId('code-editor').locator('.cm-content')
const disk = ({ home }: TestApp, file: string): string => fs.readFileSync(path.join(home, 'shop', file), 'utf8')
const openCode = async ({ page }: TestApp): Promise<void> => {
  await page.getByRole('navigation').getByRole('button', { name: /^Code/ }).first().click()
  await page.getByTestId('file-tree').waitFor()
}
const open = async (t: TestApp, ...files: string[]): Promise<void> => {
  for (const file of files) {
    await t.page.keyboard.press(`${MOD}+p`)
    await t.page.getByRole('dialog').getByRole('textbox').fill(file)
    await t.page.getByRole('option').first().waitFor()
    await t.page.keyboard.press('Enter')
    await tab(t, path.basename(file)).waitFor()
  }
}
/** Selects a word of the text as a person does, with a double click; `menu` opens the menu there. */
async function word({ page }: TestApp, text: string, menu = true): Promise<void> {
  const at = await page.evaluate((text) => {
    const walk = document.createTreeWalker(document.querySelector('.cm-content')!, NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const from = node.textContent!.indexOf(text)
      if (from < 0) continue
      const range = document.createRange()
      range.setStart(node, from)
      range.setEnd(node, from + text.length)
      const { x, y, width, height } = range.getBoundingClientRect()
      return { x: x + width / 2, y: y + height / 2 }
    }
    throw new Error(`${text} is not in the text`)
  }, text)
  await page.mouse.dblclick(at.x, at.y)
  if (menu) await page.mouse.click(at.x, at.y, { button: 'right' })
}

it('has its tabs put in another order, gone through with the keys, and closed from their menu', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await open(t, 'src/cart.ts', 'src/price.ts', 'package.json', 'notes.md')
  expect(await tabs(t)).toEqual(['cart.ts', 'price.ts', 'package.json', 'notes.md'])
  await tab(t, 'notes.md').dragTo(tab(t, 'price.ts'), { targetPosition: { x: 4, y: 10 } })
  await soon(() => tabs(t)).toEqual(['cart.ts', 'notes.md', 'price.ts', 'package.json'])
  // Let go on the far half of a tab, it comes after it: so it can also be the last one.
  await tab(t, 'cart.ts').dragTo(tab(t, 'package.json'), { targetPosition: { x: (await tab(t, 'package.json').boundingBox())!.width - 6, y: 10 } })
  await soon(() => tabs(t)).toEqual(['notes.md', 'price.ts', 'package.json', 'cart.ts'])
  await tab(t, 'price.ts').click()
  await page.keyboard.press(`${MOD}+Shift+]`)
  await soon(() => tab(t, 'package.json').getAttribute('aria-selected')).toBe('true')
  await page.keyboard.press(`${MOD}+Shift+[`)
  await page.keyboard.press(`${MOD}+Shift+[`)
  await soon(() => tab(t, 'notes.md').getAttribute('aria-selected')).toBe('true')
  await tab(t, 'price.ts').click({ button: 'right' })
  await t.shot('code-tab-menu')
  await item(t, 'Close to the right').click()
  await soon(() => tabs(t)).toEqual(['notes.md', 'price.ts'])
  await tab(t, 'price.ts').click({ button: 'right' })
  await item(t, 'Close others').click()
  await soon(() => tabs(t)).toEqual(['price.ts'])
  await tab(t, 'price.ts').click({ button: 'right' })
  await item(t, 'Close all').click()
  await soon(() => tabs(t)).toEqual([])
  expect(t.errors).toEqual([])
})

it('does with the right button in a text and in the tree what the menus offer', async () => {
  await using t = await start({ programs: { claude: claude('heard(async () => { say("ok"); await endTurn() })') } })
  const { page } = t
  const done = await outside(t)
  await openCode(t)
  await open(t, 'src/price.ts')
  await word(t, 'listPrice')
  await t.shot('code-text-menu')
  await item(t, 'Copy').click()
  await soon(() => t.copied()).toBe('listPrice')
  const before = disk(t, 'src/price.ts')
  await word(t, 'listPrice')
  await item(t, 'Cut').click()
  await soon(() => disk(t, 'src/price.ts')).toBe(before.replace('listPrice', ''))
  await editor(t).click({ button: 'right' })
  await item(t, 'Select All').click()
  await page.getByText(/\d+ selected/).waitFor()
  await editor(t).click({ button: 'right' })
  await item(t, 'Paste').click()
  await soon(() => disk(t, 'src/price.ts').trim()).toBe('listPrice')
  await page.keyboard.press(`${MOD}+z`)
  await page.keyboard.press(`${MOD}+z`)
  await soon(() => disk(t, 'src/price.ts')).toBe(before)

  await word(t, 'listPrice')
  await item(t, 'Find in Files').click()
  await soon(() => page.getByRole('textbox', { name: 'Search text', exact: true }).inputValue()).toBe('listPrice')
  await page.getByTestId('search-file').or(page.getByText('price.ts')).first().waitFor()
  await page.getByRole('radio', { name: 'Files' }).click()

  await editor(t).click({ button: 'right' })
  await item(t, 'Copy Path').click()
  await soon(() => t.copied()).toBe(path.join(t.home, 'shop/src/price.ts'))
  await editor(t).click({ button: 'right' })
  await item(t, 'Copy Relative Path').click()
  await soon(() => t.copied()).toBe('src/price.ts')
  await editor(t).click({ button: 'right' })
  await item(t, 'Reveal in Finder').or(item(t, 'Open Containing Folder')).or(item(t, 'Reveal in File Explorer')).click()
  await soon(done).toEqual([`shown ${path.join(t.home, 'shop/src/price.ts')}`])

  // The tree: beside, a new file in the folder, a copy, its search.
  await row(t, 'src').click({ button: 'right' })
  await t.shot('code-tree-menu')
  await item(t, 'New File').click()
  await page.keyboard.type('tax.ts')
  await page.keyboard.press('Enter')
  await soon(() => fs.existsSync(path.join(t.home, 'shop/src/tax.ts'))).toBe(true)
  await row(t, 'src').click({ button: 'right' })
  await item(t, 'New Folder').click()
  await page.keyboard.type('stock')
  await page.keyboard.press('Enter')
  await soon(() => fs.existsSync(path.join(t.home, 'shop/src/stock'))).toBe(true)
  await row(t, 'src/tax.ts').click({ button: 'right' })
  await item(t, 'Duplicate').click()
  await soon(() => fs.readdirSync(path.join(t.home, 'shop/src')).filter((name) => name.startsWith('tax')).length).toBe(2)
  await row(t, 'src').click({ button: 'right' })
  await item(t, 'Find in Folder').click()
  await page.keyboard.type('listPrice')
  await page.getByText('src', { exact: true }).first().waitFor()
  await t.shot('code-find-in-folder')
  expect(t.errors).toEqual([])
})

it('takes files that are dropped on the tree into the folder under them', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  const from = path.join(t.home, 'elsewhere')
  fs.mkdirSync(path.join(from, 'pictures'), { recursive: true })
  fs.writeFileSync(path.join(from, 'price list.txt'), 'tea 3')
  fs.writeFileSync(path.join(from, 'pictures/a.txt'), 'a')
  // Files with a place on the disk come only from the system: an input gives them to the page, and they are dropped from there.
  await page.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: 'given' })))
  const drop = async (files: string[], target: string): Promise<void> => {
    await page.locator('#given').setInputFiles(files)
    await page.evaluate((target) => {
      const data = new DataTransfer()
      for (const file of (document.getElementById('given') as HTMLInputElement).files!) data.items.add(file)
      const at = document.querySelector(target)!
      for (const kind of ['dragenter', 'dragover', 'drop']) at.dispatchEvent(new DragEvent(kind, { dataTransfer: data, bubbles: true, cancelable: true }))
    }, target)
  }
  await drop([path.join(from, 'price list.txt')], '[data-testid="file-row"][data-path="docs"]')
  await soon(() => fs.existsSync(path.join(t.home, 'shop/docs/price list.txt'))).toBe(true)
  await page.getByText('price list.txt added').waitFor()
  await row(t, 'docs/price list.txt').waitFor()
  // A second one of the same name does not take its place.
  fs.writeFileSync(path.join(from, 'price list.txt'), 'tea 4')
  await drop([path.join(from, 'price list.txt')], '[data-testid="file-row"][data-path="docs"]')
  await soon(() => fs.readdirSync(path.join(t.home, 'shop/docs')).filter((name) => name.startsWith('price list')).length).toBe(2)
  expect(disk(t, 'docs/price list.txt')).toBe('tea 3')
  expect(t.errors).toEqual([])
})

it('formats a file when it is saved, with the program the user gives', async () => {
  // Upper case is a format one can see.
  await using t = await start({ programs: { shout: "let all = ''; process.stdin.on('data', (d) => (all += d)).on('end', () => { if (all.includes('broken')) { console.error('line 1: broken'); process.exit(1) } process.stdout.write(all.toUpperCase()) })" } })
  const { page } = t
  await openCode(t)
  await open(t, 'src/price.ts')
  await page.getByTestId('file-more').click()
  await item(t, 'Formatter for this project').click()
  const dialog = page.getByRole('dialog', { name: 'Format on save' })
  await dialog.getByRole('textbox').first().fill('shout "unclosed')
  await dialog.getByRole('button', { name: 'Save formatter' }).click()
  await t.shot('code-formatter')
  await dialog.getByRole('alert').or(dialog.locator('[data-invalid], [aria-invalid="true"]')).first().waitFor()
  await dialog.getByRole('textbox').first().fill('shout ${file}')
  await dialog.getByRole('textbox').nth(1).fill('*.ts, src/*.{js,jsx}')
  await dialog.getByRole('button', { name: 'Save formatter' }).click()
  await dialog.waitFor({ state: 'detached' })
  await editor(t).click()
  await page.keyboard.press(`${MOD}+a`)
  await page.keyboard.type('let tea = 1')
  await page.keyboard.press(`${MOD}+s`)
  await soon(() => disk(t, 'src/price.ts').trim()).toBe('LET TEA = 1')
  await soon(() => editor(t).innerText()).toContain('LET TEA = 1')
  // A formatter that fails never keeps the file from being saved.
  await page.keyboard.press(`${MOD}+a`)
  await page.keyboard.type('broken = 1')
  await page.keyboard.press(`${MOD}+s`)
  await soon(() => disk(t, 'src/price.ts').trim()).toBe('broken = 1')
  await page.getByText(/Formatter failed/).first().waitFor()
  // It is there again when one looks, and what it is for with it.
  await page.getByTestId('file-more').click()
  await item(t, 'Formatter for this project').click()
  expect(await dialog.getByRole('textbox').nth(1).inputValue()).toBe('*.ts, src/*.{js,jsx}')
  expect(t.errors).toEqual([])
})

it('goes from conflict to conflict, writes Markdown blocks with a slash, and goes to a line by its number', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await open(t, 'merge.ts')
  await t.shot('code-conflicts')
  const cursor = page.getByTestId('cursor')
  const lines: string[] = []
  for (const back of [false, false, true]) {
    await page.getByRole('button', { name: back ? /Previous conflict/ : /Next conflict/ }).click()
    await page.waitForTimeout(150)
    lines.push(await cursor.innerText())
  }
  expect(lines).toEqual(['Ln 2, Col 1', 'Ln 8, Col 1', 'Ln 2, Col 1'])

  await open(t, 'notes.md')
  await page.getByRole('radio', { name: 'Source' }).click()
  await editor(t).click()
  await page.keyboard.press(`${MOD}+End`)
  await page.keyboard.press(`${MOD}+ArrowDown`)
  await page.keyboard.type('/tab')
  await page.locator('.cm-tooltip-autocomplete').getByText('Table').waitFor()
  await t.shot('code-slash')
  await page.waitForTimeout(150)
  await page.keyboard.press('Enter')
  await soon(() => disk(t, 'notes.md')).toBe('# Notes\n\n| A | B |\n| --- | --- |\n|  |  |\n')
  await page.keyboard.press(`${MOD}+ArrowDown`)
  await page.keyboard.type('/todo')
  await page.locator('.cm-tooltip-autocomplete').getByText('Checklist').waitFor()
  await page.waitForTimeout(150)
  await page.keyboard.press('Enter')
  await page.keyboard.type('buy tea')
  await soon(() => disk(t, 'notes.md')).toContain('- [ ] buy tea')

  await open(t, 'src/cart.ts')
  await page.keyboard.press(`${MOD}+p`)
  await page.getByRole('dialog').getByRole('textbox').fill(':12')
  await page.getByText(/line 12/i).waitFor()
  await page.keyboard.press('Enter')
  await soon(() => cursor.innerText()).toMatch(/^Ln 12,/)
  await page.keyboard.press(`${MOD}+p`)
  await page.getByRole('dialog').getByRole('textbox').fill('price.ts:2:3')
  await page.getByRole('option').first().waitFor()
  await page.waitForTimeout(200)
  await page.keyboard.press('Enter')
  await tab(t, 'price.ts').waitFor()
  await soon(() => cursor.innerText()).toBe('Ln 2, Col 3')
  expect(t.errors).toEqual([])
})

it('changes the rows and columns of a table, and copies and pastes its cells', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await open(t, 'small.csv')
  const cell = (r: number, c: number) => page.locator(`[data-testid="csv-cell"][data-at="${r}:${c}"]`)
  await cell(1, 0).click({ button: 'right' })
  await item(t, 'Insert column after').click()
  await soon(() => disk(t, 'small.csv')).toBe('name,Column 2,price\ntea,,3\nkettle,,20\n')
  await cell(1, 0).click({ button: 'right' })
  await item(t, 'Move column right').click()
  await soon(() => disk(t, 'small.csv')).toBe('Column 2,name,price\n,tea,3\n,kettle,20\n')
  await cell(1, 0).click({ button: 'right' })
  await item(t, 'Delete column').click()
  await soon(() => disk(t, 'small.csv')).toBe('name,price\ntea,3\nkettle,20\n')
  await cell(1, 0).click({ button: 'right' })
  await item(t, 'Insert row below').click()
  await soon(() => disk(t, 'small.csv')).toBe('name,price\ntea,3\n,\nkettle,20\n')
  await cell(1, 0).click()
  await copy(t)
  await soon(() => t.copied()).toBe('tea')
  await cell(2, 0).click()
  await paste(t)
  await soon(() => disk(t, 'small.csv')).toBe('name,price\ntea,3\ntea,\nkettle,20\n')
  await cell(2, 0).click({ button: 'right' })
  await item(t, 'Delete row').click()
  await page.getByRole('button', { name: /^Delimiter/ }).click()
  await item(t, 'Semicolon').click()
  await soon(() => cell(0, 0).innerText()).toBe('name,price')
  await t.shot('code-table')
  expect(t.errors).toEqual([])
})

it('shows the HTML in a Markdown file, but runs none of it, and zooms a picture where the pointer is', async () => {
  await using t = await start()
  const { page } = t
  await openCode(t)
  await open(t, 'page.md')
  const view = page.getByTestId('file-view')
  await view.getByRole('img', { name: 'A shop front' }).waitFor()
  await soon(() => view.getByRole('img', { name: 'A shop front' }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(640)
  expect(await view.getByText('Inside it.').isVisible()).toBe(true)
  expect(await view.locator('del').innerText()).toBe('old')
  // In a sentence the words stay and the tag goes.
  expect(await view.getByText('old and Ctrl').isVisible()).toBe(true)
  expect(await page.evaluate(() => 'bad' in window)).toBe(false)
  await t.shot('code-markdown-html')

  await open(t, 'docs/img/the shop.png')
  const picture = page.locator('[data-picture]')
  await picture.waitFor()
  const size = async (): Promise<number> => (await picture.boundingBox())!.width
  const first = await size()
  const { x, y } = (await picture.boundingBox())!
  await page.mouse.move(x + 100, y + 100)
  await page.keyboard.down('Control')
  for (let n = 0; n < 5; n++) await page.mouse.wheel(0, -120)
  await page.keyboard.up('Control')
  await soon(size).toBeGreaterThan(first * 2)
  await t.shot('code-picture-zoomed')
  // Larger than its place it is moved with the hand.
  const left = async (): Promise<number> => (await picture.boundingBox())!.x
  const was = await left()
  const box = (await view.boundingBox())!
  await page.mouse.move(box.x + 500, box.y + 400)
  await page.mouse.down()
  await page.mouse.move(box.x + 400, box.y + 350, { steps: 5 })
  await page.mouse.up()
  await until(async () => expect(Math.round((await left()) - was)).toBe(-100))
  expect(t.errors).toEqual([])
})
