import path from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { launch } from './harness'
import { AGENT, designed, FILES } from './design_project'

const VIEWS = ['diagrams', 'screens', 'contracts'] as const
const NAMES: Record<(typeof VIEWS)[number], string> = { diagrams: 'Diyagramlar', screens: 'Ekranlar', contracts: 'Sözleşmeler' }

/** What runs over the edge of the window, and keys shown in place of their texts. */
const wrong = (page: Page): Promise<string[]> => page.evaluate(() => {
  const found: string[] = []
  if (document.documentElement.scrollWidth > innerWidth) found.push('the page scrolls sideways')
  const canScroll = (node: HTMLElement | null): boolean => node !== null && ((node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX === 'auto') || canScroll(node.parentElement))
  for (const node of document.querySelectorAll<HTMLElement>('main button, main h1, main h2, main p, main input')) {
    const { left, right, width } = node.getBoundingClientRect()
    if (width && node.checkVisibility() && (right > innerWidth + 1 || left < 0) && !canScroll(node.parentElement)) found.push(`outside: ${node.innerText || node.ariaLabel || node.tagName}`)
    if (/^[a-z_]+(\.[a-z_]+)+$/.test(node.innerText?.trim() ?? '') && !node.closest('code, .mono') && !/\.(md|ya?ml|json|html)$/.test(node.innerText.trim())) found.push(`no text: ${node.innerText}`)
  }
  return found
})

it('fits the smallest window, in Turkish and in the light', async () => {
  await using t = await launch({
    trusted: true, projects: { klinik: FILES }, programs: { claude: AGENT }, config: { locale: 'tr', theme: 'light' }, size: [1000, 680],
    prepare: (home) => designed(path.join(home, 'klinik'))
  })
  const { page } = t
  const show = async (view: (typeof VIEWS)[number]): Promise<void> => {
    await page.getByRole('main').getByRole('button', { name: /^(Diyagramlar|Ekranlar|Sözleşmeler)$/ }).first().click()
    await page.getByRole('menuitemradio', { name: NAMES[view], exact: true }).or(page.getByRole('menuitem', { name: NAMES[view], exact: true })).click()
    await page.waitForTimeout(900)
  }
  await page.getByTestId('place-design').click()
  for (const view of VIEWS) {
    await show(view)
    await t.shot(`design-small-${view}`)
    expect([view, await wrong(page)]).toEqual([view, []])
  }
  await show('contracts')
  await page.getByRole('main').getByRole('button', { name: /times.*Free times/ }).click()
  await page.getByRole('button', { name: 'Kaynağı göster' }).click()
  await page.waitForTimeout(500)
  await t.shot('design-small-source')
  expect(await wrong(page)).toEqual([])
  expect(t.errors).toEqual([])
})
