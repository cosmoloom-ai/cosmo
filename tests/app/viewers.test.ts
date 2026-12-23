import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { FILES, prepareShop } from './code_project'
import { launch, MOD, type TestApp } from './harness'

const start = (more: Parameters<typeof launch>[0] = {}): Promise<TestApp> => launch({ trusted: true, projects: { shop: FILES }, prepare: prepareShop, ...more })
/** Opens a file by its name, from wherever the app is. */
const show = async ({ page }: TestApp, file: string): Promise<void> => {
  await page.keyboard.press(`${MOD}+p`)
  await page.getByTestId('quick-open').waitFor()
  await page.keyboard.type(file)
  await soon(() => page.getByTestId('quick-open-row').first().getAttribute('data-tip')).toBe(file)
  await page.keyboard.press('Enter')
  await page.getByTestId('file-path').filter({ hasText: file }).waitFor()
}
const disk = ({ home }: TestApp, file: string): string => fs.readFileSync(path.join(home, 'shop', file), 'utf8')
const soon = <T>(ask: () => T | Promise<T>) => expect.poll(ask, { timeout: 8000 })
const until = (check: () => unknown): Promise<unknown> => vi.waitFor(check, { timeout: 8000, interval: 50 })

it('reads Markdown as a page, with its diagrams, pictures and links (E7)', async () => {
  await using t = await start({ prepare: (home) => {
    prepareShop(home)
    const inText = fs.readFileSync(path.join(home, 'shop/docs/img/the shop.png')).toString('base64')
    fs.appendFileSync(path.join(home, 'shop/docs/checkout.md'), `\n![From the top](/docs/img/the%20shop.png)\n\n![In the text](data:image/png;base64,${inText})\n`)
  } })
  const { page } = t
  await show(t, 'docs/checkout.md')
  const text = page.getByTestId('markdown')
  await text.getByRole('heading', { name: 'Checkout' }).waitFor()
  await text.locator('svg text', { hasText: 'Totals' }).first().waitFor()
  // `%20` or a space in its name: the picture is found from the file's folder.
  // Also from the project's top, and one that stands in the text.
  for (const name of ['The shop', 'From the top', 'In the text']) await soon(() => text.getByAltText(name).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(640)
  await t.shot('view-markdown')
  await page.getByRole('navigation', { name: 'Contents' }).getByText('Questions').click()
  await text.getByText('What about refunds?').click()
  await text.getByText('They are made by hand for now.').waitFor()
  await t.shot('view-markdown-end')
  await text.getByText('the prices').click()
  await page.getByTestId('file-path').filter({ hasText: 'src/price.ts' }).waitFor()

  await show(t, 'docs/flow.mmd')
  await page.locator('svg text', { hasText: 'Customer' }).first().waitFor()
  await t.shot('view-mermaid')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await soon(async () => parseInt(await page.getByTestId('zoom').innerText(), 10)).toBeGreaterThan(100)
  expect(t.errors).toEqual([])
})

it('edits a CSV as a table and leaves the other rows as they were', async () => {
  await using t = await start()
  const { page } = t
  await show(t, 'data/orders.csv')
  const cell = (row: number, column: number) => page.locator(`[data-testid="csv-cell"][data-at="${row}:${column}"]`)
  await cell(2, 1).waitFor()
  expect(await cell(2, 1).innerText()).toBe('Hopper, Grace')
  await t.shot('view-csv')
  await cell(1, 2).click()
  await page.keyboard.type('Oxford')
  await page.keyboard.press('Enter')
  await until(() => expect(disk(t, 'data/orders.csv').split('\n')[1]).toMatch(/^1001,Ada Lovelace,Oxford,/))
  // Only that row changed: the quotes of the next are as they were.
  expect(disk(t, 'data/orders.csv').split('\n').slice(2)).toEqual(FILES['data/orders.csv']!.split('\n').slice(2))
  await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(disk(t, 'data/orders.csv')).toBe(FILES['data/orders.csv']))

  await soon(() => page.locator('[data-testid="file-row"][data-path="data/orders.csv"]').getAttribute('data-letter')).toBe(null)

  // Sorted to look at, never in the file.
  await cell(0, 5).hover()
  await cell(0, 5).getByRole('button', { name: 'Sort' }).click()
  await page.getByText('Sorted view only').waitFor()
  await t.shot('view-csv-sorted')
  expect(disk(t, 'data/orders.csv')).toBe(FILES['data/orders.csv'])
  await cell(0, 1).click({ button: 'right' })
  await t.shot('view-csv-menu')
  await page.getByRole('menuitem', { name: 'Delete column' }).click()
  await until(() => expect(disk(t, 'data/orders.csv')).toMatch(/^id,city,items/))
  expect(t.errors).toEqual([])
})

it('shows pictures and PDFs, and marks a picture for an agent', async () => {
  await using t = await start()
  const { page } = t
  await show(t, 'docs/img/the shop.png')
  await soon(() => page.getByTestId('picture').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(640)
  await t.shot('view-picture')
  await page.getByRole('button', { name: 'Annotate' }).click()
  await page.getByRole('menuitem', { name: 'New task' }).click()
  const stage = page.getByRole('dialog').locator('img')
  await stage.waitFor()
  await stage.click({ position: { x: 100, y: 100 } })
  await page.keyboard.type('This roof is crooked')
  await t.shot('view-annotate')
  await page.getByRole('dialog').getByRole('button').last().click()
  // The task that opens has the marked picture and what was said about it.
  await soon(() => page.getByRole('dialog').getByRole('textbox').first().inputValue()).toMatch(/annotated.*\.png\n1\. This roof is crooked/s)
  await t.shot('view-annotated-task')
  await page.keyboard.press('Escape')

  await show(t, 'docs/invoices.pdf')
  await page.getByTestId('pdf').getByText('Invoice 1', { exact: true }).waitFor()
  await soon(() => page.getByTestId('pdf-page').innerText()).toBe('1 of 40')
  await t.shot('view-pdf')
  await page.getByTestId('pdf').evaluate((element) => { element.scrollTop = element.scrollHeight })
  await page.getByTestId('pdf').getByText('Invoice 40').waitFor()
  await soon(() => page.getByTestId('pdf-page').innerText()).toBe('40 of 40')
  expect(t.errors).toEqual([])
})

/** Speaks as a Python with Jupyter does. With `COSMO_TEST_PYTHON` a real one runs the cells instead. */
const PYTHON = `
const say = (event, more) => process.stdout.write(JSON.stringify({ event, ...more }) + '\\n')
const show = (msg_type, content) => say('output', { msg_type, content })
let count = 0, stop = null
const done = (status = 'ok') => say('finished', { status, execution_count: count })
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { do: what, code } = JSON.parse(line)
  if (what === 'interrupt') return stop && stop()
  count++
  if (code.includes('os._exit')) { process.stderr.write('Segmentation fault'); process.exit(1) }
  if (code.includes('sleep')) return void (stop = () => { stop = null; show('error', { ename: 'KeyboardInterrupt', evalue: '', traceback: ['KeyboardInterrupt: '] }); done('error') })
  if (code.includes('for city')) show('stream', { name: 'stdout', text: 'London     15\\nNew York   12\\nRotterdam  9\\n' })
  if (code.startsWith('sum')) show('execute_result', { data: { 'text/plain': '36' }, metadata: {}, execution_count: count })
  done()
}).on('close', () => process.exit(0))
setTimeout(() => say('ready'), 100)
`

it.skipIf(process.platform === 'win32' && !process.env.COSMO_TEST_PYTHON)('runs the cells of a notebook once the user agreed, and keeps them in the file (E10)', async () => {
  const real = process.env.COSMO_TEST_PYTHON
  await using t = await start({ ...(!real && { programs: { python3: PYTHON } }), prepare: (home) => {
    prepareShop(home)
    if (real) fs.symlinkSync(path.dirname(path.dirname(real)), path.join(home, 'shop/.venv'))
  } })
  const { page } = t
  const book = (): { cells: { cell_type: string; source: string[]; outputs?: object[]; execution_count?: number | null }[] } => JSON.parse(disk(t, 'notes/orders.ipynb'))
  const cell = (n: number) => page.getByTestId('cell').nth(n)
  const kernel = () => page.getByTestId('kernel-state').innerText()
  await show(t, 'notes/orders.ipynb')
  await cell(0).getByText('Orders by city').waitFor()
  await t.shot('view-notebook')

  // Looking runs nothing, and the first run asks.
  expect(await kernel()).toBe('No kernel')
  await page.getByRole('button', { name: 'Run all' }).click()
  await page.getByTestId('notebook-notice').getByText('runs this notebook\'s code').waitFor()
  expect(await kernel()).toBe('No kernel')
  await t.shot('view-notebook-asks')
  await page.getByRole('button', { name: 'Trust and run' }).click()
  await expect.poll(() => cell(2).getByTestId('cell-output').innerText(), { timeout: 60_000 }).toBe('36')
  await soon(kernel).toBe('Kernel idle')
  await until(() => expect(book().cells[2]).toMatchObject({ execution_count: 2, outputs: [{ output_type: 'execute_result', data: { 'text/plain': ['36'] } }] }))
  await t.shot('view-notebook-ran')

  // A new cell after the last one, written and run from the keyboard.
  await cell(2).locator('pre').first().click()
  await page.keyboard.press('Shift+Enter')
  await soon(() => page.getByTestId('cell').count()).toBe(4)
  await soon(() => cell(2).getByTestId('cell-output').innerText()).toBe('36')
  await page.keyboard.type('import time; time.sleep(60)')
  await page.keyboard.press(`${MOD}+Enter`)
  await soon(kernel).toBe('Running')
  await page.getByRole('button', { name: 'Interrupt' }).first().click()
  await cell(3).getByText('KeyboardInterrupt').first().waitFor()
  await soon(kernel).toBe('Kernel idle')
  await until(() => expect(book().cells[3]!.source.join('')).toBe('import time; time.sleep(60)'))
  // What the cell before put out was replaced, not added to.
  expect(book().cells[2]!.outputs).toHaveLength(1)
  await t.shot('view-notebook-interrupted')

  // A kernel that dies says so, and the next run starts another.
  await cell(3).locator('.cm-content').click()
  await page.keyboard.press(`${MOD}+a`)
  await page.keyboard.type('import os; os._exit(3)')
  await page.keyboard.press(`${MOD}+Enter`)
  await page.getByTestId('notebook-notice').getByText('The kernel stopped').waitFor({ timeout: 20_000 })
  await t.shot('view-notebook-died')
  await cell(2).hover()
  await cell(2).getByTestId('run-cell').click()
  await cell(2).hover()
  await expect.poll(kernel, { timeout: 60_000 }).toBe('Kernel idle')

  // Cells are moved and deleted, and all of it can be taken back in the source.
  await cell(0).hover()
  await cell(0).getByRole('button', { name: 'Move down' }).click()
  await until(() => expect(book().cells.map(({ cell_type }) => cell_type)).toEqual(['code', 'markdown', 'code', 'code']))
  await page.getByRole('button', { name: 'Clear outputs' }).click()
  await until(() => expect(book().cells.every(({ outputs }) => !outputs?.length)).toBe(true))
  expect(t.errors).toEqual([])
})
