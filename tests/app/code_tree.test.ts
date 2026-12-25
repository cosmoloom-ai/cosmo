import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'

const start = (files: Record<string, string>): Promise<TestApp> => launch({ trusted: true, projects: { shop: files }, programs: { claude: claude('') } })
const rowOf = ({ page }: TestApp, path: string) => page.getByTestId('file-row').and(page.locator(`[data-path="${path}"]`))

it('shows what each file and folder is, in the tree, the tabs and the search', async () => {
  await using t = await start({
    'src/cart.ts': 'export const cart = []\n', 'src/cart.test.ts': 'cart\n', 'src/hooks/use.ts': '\n', 'plain/notes.txt': '\n', 'package.json': '{}\n', 'node_modules/x/index.js': '\n', '.gitignore': 'node_modules\n'
  })
  const { page } = t
  await page.getByTestId('place-code').click()
  const iconOf = (path: string) => rowOf(t, path).locator('svg[data-icon]')
  const look = async (path: string) => iconOf(path).evaluate((icon) => [(icon as SVGElement).dataset.icon, (icon as SVGElement).dataset.tone, 'open' in (icon as SVGElement).dataset])
  await rowOf(t, 'src').waitFor()
  expect(await look('src')).toEqual(['code', 'green', false])
  expect(await look('plain')).toEqual(['folder', 'slate', false])
  expect(await look('node_modules')).toEqual(['@nodedotjs', 'green', false])
  expect(await look('package.json')).toEqual(['@nodedotjs', 'green', false])
  await rowOf(t, 'src').click()
  await rowOf(t, 'src/cart.ts').waitFor()
  expect(await look('src')).toEqual(['code', 'green', true])
  expect(await look('src/cart.ts')).toEqual(['@typescript', 'blue', false])
  expect(await look('src/cart.test.ts')).toEqual(['flask', 'blue', false])
  // Files stand under folders of the same depth, icon under icon, and each has its colour whatever the row's is.
  const at = async (path: string) => (await iconOf(path).boundingBox())!
  expect((await at('src/cart.ts')).x).toBe((await at('src/hooks')).x)
  expect(await at('src/cart.ts')).toMatchObject({ width: 16, height: 16 })
  const fill = (path: string) => iconOf(path).evaluate((icon) => getComputedStyle(icon).fill)
  expect(await fill('package.json')).toBe(await fill('src'))
  expect(await fill('src/cart.ts')).not.toBe(await fill('src'))
  await rowOf(t, 'src/cart.ts').dblclick()
  expect(await page.getByRole('tab', { name: 'cart.ts' }).locator('svg[data-icon="@typescript"]').count()).toBe(1)
  // A folder that gets another name stays one, and shows at once what the new name means.
  await rowOf(t, 'plain').click()
  await page.keyboard.press('F2')
  await page.getByTestId('name-field').fill('docs')
  expect(await page.getByTestId('file-tree').locator('div:has(> input) > svg').evaluate((icon) => (icon as SVGElement).dataset.icon)).toBe('book')
  await page.keyboard.press('Enter')
  await rowOf(t, 'docs').waitFor()
  expect((await look('docs')).slice(0, 2)).toEqual(['book', 'blue'])
  expect(t.errors).toEqual([])
}, 60_000)

it('opens the file that is pressed first in a list that was scrolled', async () => {
  await using t = await start(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`file-${String(i).padStart(2, '0')}.ts`, '\n'])))
  const { page } = t
  await page.getByTestId('place-code').click()
  const first = (await rowOf(t, 'file-03.ts').boundingBox())!
  await page.mouse.move(first.x + 60, first.y)
  await page.mouse.wheel(0, 5000)
  await rowOf(t, 'file-50.ts').waitFor()
  await page.waitForTimeout(200)
  const before = (await rowOf(t, 'file-50.ts').boundingBox())!
  await page.mouse.click(before.x + 60, before.y + 14)
  await expect.poll(() => page.getByRole('tab').allInnerTexts()).toEqual(['file-50.ts'])
  expect((await rowOf(t, 'file-50.ts').boundingBox())!.y).toBe(before.y)
  expect(t.errors).toEqual([])
}, 60_000)
