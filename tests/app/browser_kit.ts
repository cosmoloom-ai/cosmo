import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { expect } from 'vitest'
import { claude } from './agents'
import type { TestApp } from './harness'

/** For tests of a task's browser: its page is a view of its own over the window, which Playwright's `page` does not see. */

export interface PageView {
  /** Runs in the page, as a person's own script would. */
  evaluate<T>(script: string): Promise<T>
  /** Real presses, as from a mouse: `x`, `y` in points of the view. */
  click(x: number, y: number): Promise<void>
  /** Presses the first element that matches, in its middle. */
  press(selector: string): Promise<void>
  key(keyCode: string, modifiers?: string[]): Promise<void>
  /** Where the view is in the window, and whether it is to be seen. */
  place(): Promise<{ x: number; y: number; width: number; height: number; visible: boolean }>
  url(): Promise<string>
}

/** The page on screen in the main window, or in the one of a task (`page`); without one, the last that was opened there. */
export function pageView({ app }: TestApp, where: 'main' | 'page' = 'main'): PageView {
  // Playwright answers the questions of every page itself while nobody listens to them.
  app.context().on('dialog', () => {})
  const find = `const { webContents, BrowserWindow } = electron
    const window = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('view=${where}'))
    if (!window) throw new Error('no window')
    const views = window.contentView.children.filter((view) => view.webContents && view.webContents !== window.webContents)
    // One that only an agent uses is nearly outside of the window.
    const view = views.find((view) => view.getVisible() && view.getBounds().x >= 0) ?? views.at(-1)
    if (!view) throw new Error('no page')
    const contents = view.webContents`
  const click = (x: number, y: number): Promise<void> => inMain(`
      contents.focus()
      contents.sendInputEvent({ type: 'mouseMove', x: arg.x, y: arg.y })
      contents.sendInputEvent({ type: 'mouseDown', x: arg.x, y: arg.y, button: 'left', clickCount: 1 })
      contents.sendInputEvent({ type: 'mouseUp', x: arg.x, y: arg.y, button: 'left', clickCount: 1 })`, { x, y })
  const evaluate = <T>(script: string): Promise<T> => inMain('return contents.executeJavaScript(arg, true)', script)
  const inMain = <T>(body: string, arg: unknown = null): Promise<T> =>
    app.evaluate((electron, [code, value]) => new Function('electron', 'arg', `return (async () => { ${code as string} })()`)(electron, value) as Promise<T>, [`${find}\n${body}`, arg] as const)
  return {
    evaluate, click,
    async press(selector) {
      const [x, y] = await evaluate<[number, number]>(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2] })()`)
      await click(Math.round(x), Math.round(y))
    },
    key: (keyCode, modifiers = []) => inMain(`
      contents.sendInputEvent({ type: 'keyDown', keyCode: arg.keyCode, modifiers: arg.modifiers })
      if (arg.keyCode.length === 1 && !arg.modifiers.length) contents.sendInputEvent({ type: 'char', keyCode: arg.keyCode })
      contents.sendInputEvent({ type: 'keyUp', keyCode: arg.keyCode, modifiers: arg.modifiers })`, { keyCode, modifiers }),
    place: () => inMain('return { ...view.getBounds(), visible: view.getVisible() }'),
    url: () => inMain('return contents.getURL()')
  }
}

/** The window a page of the app goes into. A page of the browser counts as a window, too, and may be told of only now. */
export async function ownWindow({ app }: TestApp): Promise<Page> {
  for (;;) {
    const window = await app.waitForEvent('window')
    if (!window.url().startsWith('http')) return window
  }
}

/** A picture of the window with the page in its place, as a person sees them together. */
export async function shotBoth({ app, page: main }: TestApp, name: string, page = main): Promise<void> {
  const folder = process.env.COSMO_SHOTS
  if (!folder) return
  const window = (await page.screenshot()).toString('base64')
  const view = await app.evaluate(async ({ BrowserWindow }, where) => {
    const window = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes(where))!
    const view = window.contentView.children.find((one) => 'webContents' in one && (one as Electron.WebContentsView).webContents !== window.webContents && one.getVisible()) as Electron.WebContentsView | undefined
    return view ? { ...view.getBounds(), picture: await Promise.race([view.webContents.capturePage().then((picture) => picture.toDataURL()), new Promise<null>((done) => setTimeout(done, 1500, null))]) } : null
  }, page === main ? 'view=main' : 'view=page')
  const drawn = await page.evaluate(async ([window, view]) => {
    const load = async (src: string): Promise<HTMLImageElement> => {
      const image = new Image()
      image.src = src
      await image.decode()
      return image
    }
    const back = await load(`data:image/png;base64,${window}`)
    const canvas = Object.assign(document.createElement('canvas'), { width: back.width, height: back.height })
    const pen = canvas.getContext('2d')!
    pen.drawImage(back, 0, 0)
    if (view?.picture) {
      const scale = back.width / innerWidth
      pen.beginPath()
      pen.roundRect(view.x * scale, view.y * scale, view.width * scale, view.height * scale, 8 * scale)
      pen.clip()
      pen.drawImage(await load(view.picture), view.x * scale, view.y * scale, view.width * scale, view.height * scale)
    }
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length)
  }, [window, view] as const)
  fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(drawn, 'base64'))
}

/** A small shop as a development server, for a stand-in agent: `serve(port)`. Its pages do what a test needs. */
export const SHOP = `
const page = (title, body) => '<!doctype html><html><head><title>' + title + '</title><meta name="viewport" content="width=device-width"><style>'
  + ':root { color-scheme: light dark } body { margin: 0; font: 16px/1.5 system-ui; background: light-dark(#fff, #14161a); color: light-dark(#1c1f26, #e8eaf0) } main { max-width: 640px; margin: 0 auto; padding: 32px 24px }'
  + 'button { padding: 10px 18px; border: 0; border-radius: 8px; background: #2456d6; color: #fff; font: inherit } input { padding: 8px 10px; font: inherit } li { display: flex; justify-content: space-between; padding: 12px 0; border-bottom: 1px solid #8884 } nav a { margin-right: 16px }'
  + '</style></head><body><main><nav><a href="/">Cart</a><a href="/about">About</a><a href="/about" target="_blank">New window</a></nav>' + body + '</main></body></html>'
const cart = page('Your cart', '<h1>Your cart</h1><ul style="padding:0"><li><span>Coffee mug</span><b>12 €</b></li><li><span>Notebook</span><b>6 €</b></li></ul>'
  + '<p><label>Discount code <input name="code" placeholder="SPRING"></label></p><button id="buy" class="cta" onclick="this.textContent=\\'Thank you\\';document.querySelector(\\'#note\\').textContent=\\'Order 1042 is on its way\\'">Buy now</button><p id="note"></p>'
  + '<button id="ask" onclick="document.querySelector(\\'#note\\').textContent = confirm(\\'Empty the cart?\\') ? \\'The cart is empty\\' : \\'Nothing happened\\'">Empty cart</button>'
  + '<p><a id="csv" href="/file.csv">Orders as a table</a></p><div style="height:900px"></div><p>The end of the page</p><script>console.error(new Error("No price for Notebook").message); console.warn("Old browser"); fetch("/api/missing"); const cta = document.querySelector("#buy"); const file = ' + JSON.stringify(process.cwd() + '/src/cart.tsx') + '; cta.__reactFiber$x1 = { type: "button", return: { type: function BuyButton() {}, _debugSource: { fileName: file, lineNumber: 12 }, return: { type: function CartPage() {}, return: null } } }; window.loads = Number(sessionStorage.loads = Number(sessionStorage.loads || 0) + 1)</script>')
const serve = (port = 0) => new Promise((done) => {
  const server = require('http').createServer((request, answer) => {
    if (request.url.startsWith('/api')) return answer.writeHead(500).end('no')
    if (request.url === '/file.csv') return answer.writeHead(200, { 'content-disposition': 'attachment; filename=orders.csv' }).end('a,b')
    answer.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(request.url === '/about' ? page('About us', '<h1>About us</h1><p>We sell mugs.</p>') : cart)
  })
  server.listen(port, '127.0.0.1', () => done(server.address().port))
})
`

/** The options of a test with that shop as its project; `script` is what the agent does with any other message. */
export const shop = (script = '', more: object = {}) => ({
  // A computer without a microphone would say no by itself, and one with it is none of a test's business.
  trusted: true, args: ['--use-fake-device-for-media-stream'], projects: { shop: { 'src/cart.tsx': 'export const total = 0\n' } },
  programs: { claude: claude(`${SHOP}\nheard(async (text) => { if (text.includes('Serve it')) { await serve(); say('The shop is served.') } else { ${script || "say('Heard: ' + text)"} } await endTurn() })`) }, ...more
})

/** Starts a task; the id of its session. */
export const start = (t: TestApp, title: string, prompt: string, placement = 'main', permission?: string): Promise<string> =>
  t.page.evaluate(async ([root, title, prompt, placement, permission]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt, placement, ...(permission && { seat: { agent: 'claude_code', model: '', effort: 'default', permission } }) }])
    if ('error' in result) throw new Error(result.error.message)
    return result.ok as string
  }, [path.join(t.home, 'shop'), title, prompt, placement, permission] as const)

export const goTo = (t: TestApp, title: string): Promise<void> => t.page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: new RegExp(title) }).click()

/** A task that serves the shop, with its browser open on it. */
export async function openShop(t: TestApp, permission?: string): Promise<ReturnType<typeof pageView>> {
  await start(t, 'Cart page', 'Serve it', 'main', permission)
  await goTo(t, 'Cart page')
  await t.page.getByText('The shop is served.').waitFor({ timeout: 20_000 })
  await t.page.getByRole('main').getByRole('button', { name: 'Browser', exact: true }).click()
  const view = pageView(t)
  await expect.poll(() => view.evaluate('document.querySelector("h1")?.textContent').catch(() => null), { timeout: 20_000 }).toBe('Your cart')
  return view
}

/** For `shop`: an agent that is told to work from a folder and does in its browser what a test puts there, one step after the other. */
export const DRIVEN = `const from = /Steps are in (\\S+)/.exec(text)
  // A terminal where nothing moves counts as an agent that has finished.
  const busy = setInterval(() => process.stdout.write('.'), 500)
  for (let n = 0; from; n++) {
    const file = path.join(from[1], String(n))
    while (!fs.existsSync(file)) await wait(25)
    const argv = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (argv.length === 0) break
    const { out, err } = await ran(['browser', ...argv])
    fs.writeFileSync(file + '.new', out + err)
    fs.renameSync(file + '.new', file + '.out')
  }
  clearInterval(busy)
  say('That is all.')`

/** Starts such an agent; what it returns has it run a command and gives what the agent read, or without words ends its turn. */
export async function driven(t: TestApp, title: string, placement = 'main', permission?: string): Promise<(...argv: string[]) => Promise<string>> {
  const folder = path.join(t.home, title.replaceAll(' ', '-'))
  fs.mkdirSync(folder)
  await start(t, title, `Steps are in ${folder}`, placement, permission)
  let n = 0
  return async (...argv) => {
    const file = path.join(folder, String(n++))
    fs.writeFileSync(`${file}.new`, JSON.stringify(argv))
    fs.renameSync(`${file}.new`, file)
    if (argv.length === 0) return ''
    await expect.poll(() => fs.existsSync(`${file}.out`), { timeout: 15_000 }).toBe(true)
    return fs.readFileSync(`${file}.out`, 'utf8')
  }
}
