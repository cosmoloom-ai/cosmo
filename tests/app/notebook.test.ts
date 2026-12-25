import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { launch } from './harness'

const NOTEBOOK = {
  cells: [
    { cell_type: 'markdown', id: 'top', metadata: {}, source: ['# Orders\n', 'What was sold **last week**.'] },
    { cell_type: 'code', id: 'sum', metadata: {}, execution_count: null, outputs: [], source: ['print(12 * 3)'] },
    { cell_type: 'code', id: 'loop', metadata: {}, execution_count: null, outputs: [], source: ['while True: pass'] }
  ],
  metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3' } }, nbformat: 4, nbformat_minor: 5
}

/** Stands in for a Python with a kernel: it knows what the cells of this test say. Without `ipykernel` as long as `no-kernel` is there. */
const PYTHON = `#!${process.execPath}
const fs = require('node:fs')
const missing = __dirname + '/no-kernel'
const tell = (event) => console.log(JSON.stringify(event))
if (process.argv.includes('pip')) fs.rmSync(missing)
else if (fs.existsSync(missing)) tell({ event: 'no-jupyter' })
else {
  let count = 0
  const done = (status) => tell({ event: 'finished', status, execution_count: ++count })
  const say = (msg_type, content) => tell({ event: 'output', msg_type, content })
  tell({ event: 'ready' })
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { do: what, code } = JSON.parse(line)
    if (what === 'interrupt') return say('error', { ename: 'KeyboardInterrupt', evalue: '', traceback: ['KeyboardInterrupt'] }), done('error')
    if (code.startsWith('while')) return say('stream', { name: 'stdout', text: 'still counting\\n' })
    say('stream', { name: 'stdout', text: code === 'print(12 * 3)' ? '36\\n' : 'seen: ' + code + '\\n' })
    done('ok')
  }).on('close', () => process.exit(0))
}
`

it('shows, changes and runs the cells of a notebook', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'orders.ipynb': `${JSON.stringify(NOTEBOOK, null, 1)}\n` } },
    prepare: (home) => {
      const bin = path.join(home, 'shop/.venv/bin')
      fs.mkdirSync(bin, { recursive: true })
      fs.writeFileSync(path.join(bin, 'python'), PYTHON, { mode: 0o755 })
      fs.writeFileSync(path.join(bin, 'no-kernel'), '')
    }
  })
  const { page, home } = t
  page.setDefaultTimeout(8000)
  const disk = (): { cells: { cell_type: string; source: string[]; outputs?: { text?: string[] }[]; execution_count?: number | null }[] } => JSON.parse(fs.readFileSync(path.join(home, 'shop/orders.ipynb'), 'utf8'))
  await page.getByTestId('place-code').click()
  await page.getByText('orders.ipynb').first().click()
  const cells = page.getByTestId('cell')
  await cells.nth(0).getByRole('heading', { name: 'Orders' }).waitFor()
  expect(await cells.count()).toBe(3)
  const run = async (n: number): Promise<void> => {
    await cells.nth(n).hover()
    await cells.nth(n).getByTestId('run-cell').click()
  }

  // It is code from a file: the user is asked before the first cell runs.
  await run(1)
  const notice = page.getByTestId('notebook-notice')
  await notice.getByText(/runs this notebook's code on your computer with \.venv/).waitFor()
  await t.shot('notebook-trust')
  await notice.getByRole('button', { name: 'Trust and run' }).click()
  await notice.getByText(/has no Jupyter kernel/).waitFor()
  await notice.getByRole('button', { name: 'Install ipykernel' }).click()
  await notice.getByText('ipykernel is installed.').waitFor()

  await run(1)
  await cells.nth(1).getByTestId('cell-output').getByText('36').waitFor()
  await page.getByRole('tab').first().hover()
  await cells.nth(1).getByText('[1]').waitFor()
  await page.getByTestId('kernel-state').getByText('Kernel idle').waitFor()

  // One that does not end is stopped, and says so.
  await run(2)
  await cells.nth(2).getByText('still counting').waitFor()
  await t.shot('notebook-running')
  await t.shotOther('notebook-running')
  // In a small window nothing of the bar lies over another part.
  const resize = (width: number) => t.app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setContentSize(width, 900), width)
  await resize(1000)
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1000)
  const [state, python] = await Promise.all([page.getByTestId('kernel-state').boundingBox(), page.getByRole('button', { name: 'Python for this notebook' }).boundingBox()])
  expect(state!.x + state!.width).toBeLessThanOrEqual(python!.x)
  await resize(1440)
  await page.getByRole('button', { name: 'Interrupt' }).first().click()
  await cells.nth(2).getByText('KeyboardInterrupt').waitFor()

  // With the keyboard alone: a new cell after the last, written, run, and the next one begun.
  await page.getByTestId('notebook').focus()
  await page.keyboard.press('Shift+Enter')
  await cells.nth(2).getByText('still counting').waitFor()
  await page.getByRole('button', { name: 'Interrupt' }).first().click()
  await expect.poll(() => cells.count()).toBe(4)
  await cells.nth(3).getByRole('textbox').click()
  // What marks the cell that is written in is not cut off at any side of it.
  const room = await cells.nth(3).evaluate((cell) => {
    const [around, editor] = [cell, cell.querySelector('.cm-editor')!.closest('[class*="editor"]')!].map((one) => one.getBoundingClientRect())
    return Math.min(editor!.left - around!.left, around!.right - editor!.right, editor!.top - around!.top, around!.bottom - editor!.bottom)
  })
  expect(room).toBeGreaterThanOrEqual(3)
  await t.shot('notebook-writing')
  await page.keyboard.type('total')
  await page.keyboard.press('ControlOrMeta+Enter')
  await cells.nth(3).getByText('seen: total').waitFor()

  await cells.nth(0).hover()
  await cells.nth(0).getByRole('button', { name: 'Move down' }).click()
  await expect.poll(() => cells.nth(1).getByRole('heading', { name: 'Orders' }).count()).toBe(1)
  await cells.nth(3).hover()
  await cells.nth(3).getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Delete cell' }).click()
  await expect.poll(() => cells.count()).toBe(3)
  await t.shot('notebook-changed')
  await page.keyboard.press('ControlOrMeta+s')
  await expect.poll(() => disk().cells.map(({ source }) => source.join('').split('\n')[0])).toEqual(['print(12 * 3)', '# Orders', 'while True: pass'])
  expect(disk().cells[0]).toMatchObject({ execution_count: 1, outputs: [{ text: ['36\n'] }] })

  // Another program changes a cell: it is there at once, and what the others gave stays.
  const changed = disk()
  changed.cells[1]!.source = ['# Orders of the week']
  fs.writeFileSync(path.join(home, 'shop/orders.ipynb'), `${JSON.stringify(changed, null, 1)}\n`)
  await cells.nth(1).getByRole('heading', { name: 'Orders of the week' }).waitFor()
  await cells.nth(0).getByTestId('cell-output').getByText('36').waitFor()

  await page.getByRole('button', { name: 'Clear outputs' }).click()
  await expect.poll(() => page.getByTestId('cell-output').count()).toBe(0)
  await page.getByRole('button', { name: 'Restart kernel' }).click()
  await page.getByTestId('kernel-state').getByText('No kernel').waitFor()
  expect(t.errors).toEqual([])
})
