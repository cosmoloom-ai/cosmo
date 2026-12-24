import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { launch } from './harness'
import { item, soon } from './menu_kit'

const code = (id: string, source: string) => ({ cell_type: 'code', id, metadata: {}, execution_count: null, outputs: [], source: [source] })
const NOTEBOOK = {
  cells: [code('who', 'who'), code('bar', 'progress'), code('slow', 'slow'), code('gone', 'never'), code('last', 'last'), code('end', 'crash')],
  metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3' } }, nbformat: 4, nbformat_minor: 5
}

/** Stands in for a Python with a kernel, which knows its own folder. */
const PYTHON = `#!${process.execPath}
let count = 0
const tell = (event) => console.log(JSON.stringify(event))
const done = () => tell({ event: 'finished', status: 'ok', execution_count: ++count })
const say = (text) => tell({ event: 'output', msg_type: 'stream', content: { name: 'stdout', text: text + '\\n' } })
if (require('node:fs').existsSync(__dirname + '/broken')) { console.error('No module named encodings'); process.exit(3) }
tell({ event: 'ready' })
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { code } = JSON.parse(line)
  if (code === 'who') say('I am ' + require('node:path').basename(require('node:path').dirname(__dirname)))
  else if (code === 'progress') {
    say('1 of 2')
    tell({ event: 'output', msg_type: 'clear_output', content: { wait: true } })
    say('2 of 2')
  } else if (code === 'crash') { console.error('Out of memory'); process.exit(9) }
  else if (code === 'slow') return setTimeout(() => { say('it took a while'); done() }, 1500)
  else say('ran ' + code)
  done()
}).on('close', () => process.exit(0))
`

it('changes the Python of a notebook, lets a cell clear what it wrote, and goes on when one that waits is deleted', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'orders.ipynb': `${JSON.stringify(NOTEBOOK, null, 1)}\n` } },
    prepare: (home) => {
      for (const name of ['.venv', 'venv', '.conda']) {
        const bin = path.join(home, 'shop', name, 'bin')
        fs.mkdirSync(bin, { recursive: true })
        fs.writeFileSync(path.join(bin, 'python'), PYTHON, { mode: 0o755 })
      }
      fs.writeFileSync(path.join(home, 'shop/.conda/bin/broken'), '')
    }
  })
  const { page } = t
  await page.getByTestId('place-code').click()
  await page.getByText('orders.ipynb').first().click()
  const cells = page.getByTestId('cell')
  const run = async (n: number): Promise<void> => {
    await cells.nth(n).hover()
    await cells.nth(n).getByTestId('run-cell').click()
  }
  const notice = page.getByTestId('notebook-notice')
  await run(0)
  await notice.getByRole('button', { name: 'Dismiss' }).click()
  await notice.waitFor({ state: 'detached' })
  await run(0)
  await notice.getByRole('button', { name: 'Trust and run' }).click()
  await cells.nth(0).getByText('I am .venv').waitFor()

  // Another Python: the kernel of the first one ends, and the next cell runs in the other.
  const python = page.getByRole('button', { name: 'Python for this notebook' })
  await python.click()
  await item(t, /^venv/).click()
  await page.getByTestId('kernel-state').getByText('No kernel').waitFor()
  await run(0)
  await cells.nth(0).getByText('I am venv').waitFor()

  await run(1)
  await cells.nth(1).getByText('2 of 2').waitFor()
  await soon(() => cells.nth(1).getByText('1 of 2').count()).toBe(0)

  // Three wait for their turn; the one in the middle goes.
  await run(2)
  await run(3)
  await run(4)
  await cells.nth(3).getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Delete cell' }).click()
  await cells.nth(2).getByText('it took a while').waitFor()
  await cells.nth(3).getByText('ran last').waitFor()

  // A kernel that dies says why, and the next run starts a new one.
  await run(4)
  await notice.getByText(/The kernel stopped\..*Out of memory/s).waitFor()
  await t.shot('notebook-died')
  await run(0)
  await cells.nth(0).getByText('I am venv').waitFor()

  // A Python that does not even start.
  await python.click()
  await item(t, /^\.conda/).click()
  await run(0)
  await notice.getByText(/No module named encodings/).waitFor()
  await t.shot('notebook-no-start')
  expect(t.errors).toEqual([])
})
