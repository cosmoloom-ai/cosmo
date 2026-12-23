import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as i18n from '../../src/core/i18n'
import * as screens from '../../src/core/screens'
import { Device, Screen } from '../../src/core/screens'
import { cropPng } from '../../src/core/screens/png'
import { Store } from '../../src/core/store'

let dir: string
let store: Store
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
  store = new Store(dir)
  store.ensure()
  i18n.setLocale('en')
})
afterEach(() => {
  screens.setThumbRenderer(null)
  fs.rmSync(dir, { recursive: true, force: true })
})

const PAGE = '<!DOCTYPE html><html></html>'
const add = (title: string, more: Partial<Screen> = {}): Screen => screens.save(store, { ...Screen.default(), title, ...more }, PAGE)
const index = (): string => store.path('ui/screens.json')
const names = (): string[] => screens.list(store).map((s) => s.name).sort()

describe('screens on disk', () => {
  it('are saved, listed and deleted', () => {
    const s = add('Login page', { prompt: 'with email', device: 'web' })
    expect(s.name).toBe('login-page')
    expect(screens.list(store)).toEqual([s])
    expect(JSON.parse(fs.readFileSync(index(), 'utf8'))).toEqual([{ name: 'login-page', title: 'Login page', prompt: 'with email', device: 'web', updated: s.updated }])
    fs.mkdirSync(store.path('ui/.thumbs'))
    for (const f of ['login-page-1.png', 'login-page-2-1.png']) fs.writeFileSync(store.path(`ui/.thumbs/${f}`), '')
    screens.delete_(store, 'login-page')
    expect(names()).toEqual([])
    expect(fs.existsSync(screens.htmlPath(store, 'login-page'))).toBe(false)
    expect(fs.readdirSync(store.path('ui/.thumbs'))).toEqual(['login-page-2-1.png'])
  })

  it('never replace another when they are new', () => {
    add('Cart')
    expect(screens.uniqueName(store, 'cart')).toBe('cart-2')
    expect([add('Cart').name, add('Cart!').name, names()]).toEqual(['cart-2', 'cart-3', ['cart', 'cart-2', 'cart-3']])
  })

  it('get a new time with every change, for the pictures', () => {
    const s = add('Cart')
    const changed = screens.save(store, s, '<html>2</html>')
    expect(changed.updated).toBeGreaterThan(s.updated)
    expect([names(), fs.readFileSync(screens.htmlPath(store, 'cart'), 'utf8')]).toEqual([['cart'], '<html>2</html>'])
  })

  it.each(['', '../secret', 'a/b', 'a\\b', 'Cart', 'x.html', '..', 'c:x', 'x'.repeat(121)])('"%s" is no name of one', (name) => {
    expect(screens.validName(name)).toBe(false)
    expect(() => screens.delete_(store, name)).toThrow('not a screen name')
    expect(() => screens.setPositions(store, [[name, 0, 0]])).toThrow('not a screen name')
  })

  it('stay inside their folder whatever the index says', () => {
    fs.mkdirSync(store.path('ui'))
    fs.writeFileSync(index(), '[{"name": "../../victim", "title": "x"}, 7, {"name": "gone"}]')
    fs.writeFileSync(path.join(dir, 'victim.html'), 'keep')
    expect(screens.list(store)).toEqual([])
    expect(() => add('x', { name: '../x' })).toThrow('not a screen name')
  })

  it('are not lost with a damaged index', () => {
    fs.mkdirSync(store.path('ui'))
    fs.writeFileSync(index(), '[{"name": ')
    expect(() => add('Login')).toThrow('not valid JSON')
    expect(fs.readdirSync(store.path('ui')).map((f) => f.replace(/corrupt-.*/, 'corrupt'))).toEqual(['screens.json.corrupt'])
  })

  it('read entries that say less, or something newer', () => {
    fs.mkdirSync(store.path('ui'))
    for (const n of ['a', 'b']) fs.writeFileSync(screens.htmlPath(store, n), PAGE)
    fs.writeFileSync(index(), '[{"name":"a","title":"A"},{"name":"b","device":"watch","updated":"soon","x":3,"y":null}]')
    expect(screens.list(store)).toEqual([{ name: 'a', title: 'A', prompt: '', device: 'desktop', updated: 0 }, { name: 'b', title: '', prompt: '', device: 'desktop', updated: 0, x: 3 }])
  })
})

describe('other designs of a screen', () => {
  const html = (name: string): string => fs.readFileSync(screens.htmlPath(store, name), 'utf8')

  it('are no part of the product until one is chosen', () => {
    const cart = add('Cart', { prompt: 'a table' })
    const other = screens.save(store, { ...Screen.default(), title: 'Cart', prompt: 'cards', variant_of: 'cart' }, '<html>cards</html>')
    expect(other).toMatchObject({ name: 'cart-2', variant_of: 'cart' })
    expect(screens.chosen(screens.list(store)).map((s) => s.name)).toEqual(['cart'])
    expect(screens.tasksNote(store)).not.toContain('cart-2')
    expect(screens.choose(store, 'cart-2')).toMatchObject({ name: 'cart', prompt: 'cards' })
    expect([html('cart'), html('cart-2')]).toEqual(['<html>cards</html>', PAGE])
    expect(screens.list(store).find((s) => s.name === 'cart-2')).toMatchObject({ prompt: 'a table', variant_of: 'cart' })
    expect(() => screens.choose(store, cart.name)).toThrow('not another design')
  })

  it('stand for themselves when their screen is deleted', () => {
    add('Cart')
    add('Cart', { variant_of: 'cart' })
    screens.delete_(store, 'cart')
    expect(screens.list(store)).toMatchObject([{ name: 'cart-2' }])
    expect(screens.list(store)[0]).not.toHaveProperty('variant_of')
  })
})

describe('states of a page', () => {
  it.each([
    ['<head><meta name="cosmo-states" content="empty, loading ,empty,error"></head>', ['empty', 'loading', 'error']],
    ["<META content='Boş, Yükleniyor' name=cosmo-states>", ['Boş', 'Yükleniyor']],
    ['<meta name="cosmo-states" content="default, <b>, ../x, ">', []],
    ['<meta name="viewport" content="width=1"><body><meta name="cosmo-states" content="late">', []],
  ])('%s', (page, states) => expect(screens.statesOf(page)).toEqual(states))
})

describe('names', () => {
  it.each([['Giriş', 'giris'], ['Kiracı ve Yetki Yönetimi', 'kiraci-ve-yetki-yonetimi'], ['İÇERİK ÖĞESİ', 'icerik-ogesi'], ['Élan Größe Łódź', 'elan-grosse-lodz'], ['日本', 'untitled']])(
    '%s → %s', (title, name) => expect(screens.nameFor(title)).toBe(name))

  it('are cut without a dash at the end', () => expect(screens.nameFor(`${'a'.repeat(79)} b`)).toBe('a'.repeat(79)))
})

describe('devices', () => {
  it('follow the manifest', () => {
    const first = (json: string): Device => {
      fs.writeFileSync(store.path('manifest.json'), json)
      return screens.defaultDevice(store)
    }
    expect(screens.defaultDevice(store)).toBe('web')
    expect(first('{"presets":["desktop"]}')).toBe('desktop')
    expect(first('{"presets":["library"],"projects":[{"id":"a","presets":["cli","mobile"]}]}')).toBe('mobile')
  })

  it('have a name each', () => {
    for (const d of Device.all()) expect(i18n.t(Device.key(d))).not.toBe(Device.key(d))
    expect([Device.fromId('web'), Device.fromId('watch')]).toEqual(['web', null])
  })
})

describe('replies', () => {
  const page = '<!DOCTYPE html>\n<html><body>x</body></html>'
  it.each([
    ['a fence', `Here:\n\`\`\`html\n${page}\n\`\`\`\nIt ends with </html>.`, page],
    ['an end before the start', `I close </html> properly.\n${page}`, page],
    ['a start in the words before', `A \`<!DOCTYPE html>\` page:\n${page}\n`, page],
    ['a page inside the page', '<html><script>const s = "</html>"</script></html>', '<html><script>const s = "</html>"</script></html>'],
    ['an end that is missing', '```html\n<html><body>x\n```', '<html><body>x'],
  ])('with %s', (_, reply, html) => expect(screens.extractHtml(reply)).toBe(html))

  it('without a page are an error', () => expect(() => screens.extractHtml('no html, only a <htmlish> thing')).toThrow('no HTML document'))

  it.each([
    ['<html><head><TITLE>\n Sepet &amp; Ödeme </title>', 'Sepet & Ödeme'],
    ['<title>&amp;lt;b&#62;</title>', '&lt;b>'],
    ['<title></title>', null],
    ['<head></head><body><svg><title>Icon</title></svg>', null],
    [`<title>${'x'.repeat(81)}</title>`, null],
  ])('%s is titled %s', (html, title) => expect(screens.htmlTitle(html)).toBe(title))
})

describe('prompts', () => {
  it('make the screens the specification of tasks about UI', () => {
    expect(screens.agentBrief(store, 'Build the login page')).toBeNull()
    expect(screens.tasksNote(store)).toBe('')
    add('Login', { device: 'web' })
    add('Orders')
    const brief = screens.agentBrief(store, 'Implement the screen. The approved design is `.cosmo/ui/login.html`')!
    const [mine, others] = brief.split('Other screens')
    expect(mine).toContain('1:1')
    expect(mine).toContain('- `.cosmo/ui/login.html` — Login (web, 1440×900)')
    expect(others).toContain('orders.html')
    expect(screens.tasksNote(store)).toContain('`.cosmo/ui/orders.html`')
  })

  it.each([
    ['Add a dashboard page', true], ['Giriş ekranını yap', true], ['The UI is slow', true], ['add a form', true],
    ['Fix the database migration', false], ['Format the build output of docker compose', false], ['Tune the reactor', false],
  ])('"%s" is about UI: %s', (task, ui) => {
    add('Zebra')
    expect(screens.agentBrief(store, task) !== null).toBe(ui)
  })

  it('name only the screens a task names', () => {
    for (const t of ['Cart', 'Shopping cart', 'Login']) add(t)
    add('Cart')
    const mine = (task: string): string[] => [...(screens.agentBrief(store, task)?.split('this task implements:')[1]?.split('\nOther')[0] ?? '').matchAll(/ui\/([\w-]+)\.html/g)].map((m) => m[1]!).sort()
    expect(mine('see ui/cart-2')).toEqual(['cart-2'])
    expect(mine('build shopping-cart.html')).toEqual(['shopping-cart'])
    expect(mine('the login, .cosmo/ui/cart.html')).toEqual(['cart', 'login'])
  })

  it('design for the device and link the others', () => {
    const pay = { ...Screen.default(), name: 'pay', title: 'Pay' }
    const p = screens.prompt('A cart', 'web', 'ctx', null, [pay, { ...pay, name: '../x' }])
    expect(p).toMatch(/^Design this screen: A cart\n\nReturn ONE complete/)
    expect(p).toContain('viewport 1440×900 (web)')
    expect(p).toMatch(/like one product:\n {2}- `pay\.html` — Pay \(desktop\)\n\n## Project context\nctx\n$/)
    expect(screens.prompt('Bigger', 'mobile', '', PAGE, [])).toContain(`Request: Bigger\n\nCurrent HTML:\n${PAGE}`)
    expect(screens.agentRequestNew('A cart', ['web', 'mobile'], [pay])).toMatch(/- `web` \(1440×900\): .*\n- `mobile` \(390×844\): .*\n\nEach screen/)
    expect(screens.agentRequestRevise(pay, 'Bigger')).toContain('`.cosmo/ui/pay.html` ("Pay", desktop 1280×800) as requested: Bigger')
  })
})

describe('the canvas', () => {
  it('shows the screens where they were put', () => {
    add('Cart')
    add('Pay', { device: 'mobile' })
    screens.setPositions(store, [['cart', 10, 20], ['gone', 1, 1]])
    const data = screens.canvasData(screens.list(store), { selected: 'pay' }) as { screens: Record<string, unknown>[]; devices: unknown[]; labels: Record<string, string>; selected: string }
    const by = (name: string): Record<string, unknown> => data.screens.find((s) => s.name === name)!
    expect(by('cart')).toMatchObject({ x: 10, y: 20, w: 1280, h: 800, deviceLabel: 'Desktop' })
    expect(by('pay')).toMatchObject({ x: null, y: null, w: 390, h: 844 })
    expect([data.selected, data.devices.length]).toEqual(['pay', 4])
    for (const label of Object.values(data.labels)) expect(label).not.toMatch(/^screens\./)
    expect(add('Cart', { name: 'cart', x: 10, y: 20 })).toMatchObject({ x: 10, y: 20 })
  })

  it('cannot be ended by a title', () => {
    const title = "</script><!--<script>alert(1)</script> $&$'"
    const html = screens.canvasHtml(screens.canvasData([{ ...Screen.default(), name: 'evil', title }], {}))
    expect(html.match(/<\/script>/g)).toHaveLength(1)
    expect(html).not.toContain('/*COSMO_DATA*/null')
    const json = /(\{"screens":.*\})/.exec(html)![1]!
    expect((JSON.parse(json) as { screens: Screen[] }).screens[0]!.title).toBe(title)
  })

  it('is written for the browser', () => {
    expect(() => screens.writeCanvas(store)).toThrow('no screens yet')
    add('Login page')
    expect(fs.readFileSync(screens.writeCanvas(store), 'utf8')).toContain('"name":"login-page"')
    expect(screens.fileUrl('/tmp/a b#ş.html')).toBe('file:///tmp/a%20b%23%C5%9F.html')
  })

  it('loads its page and the screens, nothing else', async () => {
    add('Cart')
    fs.writeFileSync(path.join(dir, 'secret.html'), 'no')
    const load = async (p: string): Promise<string | null> => (await screens.canvasFile(store, p, () => 'PAGE'))?.toString() ?? null
    expect([await load('/canvas.html'), await load('/cart.html?v=3')]).toEqual(['PAGE', PAGE])
    for (const bad of ['/../secret.html', '/..%2Fsecret.html', '/sub/cart.html', '/screens.json', '/cart.png', '/cart', '/missing.html']) expect(await load(bad)).toBeNull()
  })
})

describe('pictures', () => {
  /** A picture whose pixels say where they are. */
  function picture(width: number, height: number): Buffer {
    const png = new PNG({ width, height })
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) png.data.set([x % 256, y % 256, (x * y) % 256, 255], (y * width + x) * 4)
    return PNG.sync.write(png)
  }

  it('are drawn once and replace the older ones', async () => {
    const s = add('Home')
    add('Home page')
    const thumbs = store.path('ui/.thumbs')
    fs.mkdirSync(thumbs)
    for (const f of ['home-17.png', 'home-17.frame.html', 'home-page-1712000000.png', 'home-.png', 'homepage-1.png']) fs.writeFileSync(path.join(thumbs, f), '')
    const draw = vi.fn(() => Promise.resolve(Buffer.from('png')))
    screens.setThumbRenderer(draw)
    const file = screens.thumbPath(store, s)
    expect(await Promise.all([screens.renderThumb(store, s), screens.renderThumb(store, s)])).toEqual([file, file])
    expect(await screens.renderThumb(store, s)).toBe(file)
    expect(draw.mock.calls).toEqual([[screens.htmlPath(store, 'home'), 1280, 800, expect.any(AbortSignal)]])
    expect(fs.readdirSync(thumbs).sort()).toEqual(['home-.png', path.basename(file), 'home-page-1712000000.png', 'homepage-1.png'].sort())
  })

  it('that cannot be drawn are none', async () => {
    const s = add('Home')
    screens.setThumbRenderer(() => Promise.reject(new Error('stuck')))
    expect(await screens.renderThumb(store, s)).toBeNull()
    screens.setThumbRenderer(() => Promise.resolve(null))
    expect(await screens.renderThumb(store, s)).toBeNull()
    expect(fs.existsSync(store.path('ui/.thumbs'))).toBe(false)
  })

  it('that never come do not hold up the others', async () => {
    const all = ['A', 'B', 'C'].map((title) => add(title))
    const signals: AbortSignal[] = []
    screens.setThumbRenderer((file, _width, _height, late) => {
      signals.push(late)
      return file.endsWith('c.html') ? Promise.resolve(Buffer.from('png')) : new Promise(() => {})
    })
    vi.useFakeTimers()
    try {
      const drawn = Promise.all(all.map((s) => screens.renderThumb(store, s)))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await drawn).toEqual([null, null, screens.thumbPath(store, all[2]!)])
      expect(signals.map((s) => s.aborted)).toEqual([true, true, false])
    } finally {
      vi.useRealTimers()
    }
  })

  it('are cut from a wider window', async () => {
    const cut = PNG.sync.read(await cropPng(picture(300, 40), 120, 30))
    const whole = PNG.sync.read(picture(300, 40))
    expect([cut.width, cut.height]).toEqual([120, 30])
    for (let y = 0; y < 30; y++) expect(cut.data.subarray(y * 480, (y + 1) * 480).equals(whole.data.subarray(y * 1200, y * 1200 + 480))).toBe(true)
    const small = picture(10, 10)
    expect(await cropPng(small, 20, 20)).toBe(small)
    await expect(cropPng(Buffer.from('GIF89a'), 1, 1)).rejects.toThrow('not a PNG')
  })

  const installed = screens.headlessBrowser()

  it.skipIf(installed !== null || process.platform === 'win32')('are drawn by a browser in a window of its own profile, and nothing is left behind', async () => {
    const s = add('Phone', { device: 'mobile' })
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'draw.cjs'), `
      const fs = require('node:fs'), { PNG } = require(${JSON.stringify(path.resolve('node_modules/pngjs'))})
      const args = process.argv.slice(2), flag = (name) => args.find((a) => a.startsWith(name + '=')).slice(name.length + 1)
      const [width, height] = flag('--window-size').split(',').map(Number)
      fs.writeFileSync(${JSON.stringify(path.join(dir, 'asked.json'))}, JSON.stringify({ width, height, profile: flag('--user-data-dir'), page: fs.readFileSync(new URL(args.at(-1)), 'utf8') }))
      fs.writeFileSync(flag('--screenshot'), PNG.sync.write(new PNG({ width, height })))`)
    fs.writeFileSync(path.join(bin, 'google-chrome'), `#!/bin/sh\nexec "${process.execPath}" "${bin}/draw.cjs" "$@"\n`, { mode: 0o755 })
    vi.stubEnv('PATH', bin)
    vi.stubEnv('TMPDIR', dir)
    try {
      const png = PNG.sync.read(fs.readFileSync((await screens.renderThumb(store, s))!))
      expect([png.width, png.height]).toEqual([390, 844])
    } finally {
      vi.unstubAllEnvs()
    }
    const asked = JSON.parse(fs.readFileSync(path.join(dir, 'asked.json'), 'utf8')) as Record<string, string>
    expect(asked).toMatchObject({ width: 600, height: 844, profile: expect.stringContaining(path.join(dir, 'cosmo-thumb-')) as string })
    expect(asked.page).toContain(`width:390px;height:844px}</style><iframe src="${screens.fileUrl(screens.htmlPath(store, 'phone'))}">`)
    expect(fs.readdirSync(dir).sort()).toEqual(['.cosmo', 'asked.json', 'bin'])
  })

  it.skipIf(!installed)('are drawn by an installed browser at the size of a phone', async () => {
    const s = screens.save(store, { ...Screen.default(), title: 'Phone', device: 'mobile' }, '<!DOCTYPE html><html><body style="margin:0;background:#0000ff"><div style="float:right;width:40px;height:844px;background:#ff0000"></div></body></html>')
    const png = PNG.sync.read(fs.readFileSync((await screens.renderThumb(store, s))!))
    const at = (x: number): number[] => [...png.data.subarray((400 * png.width + x) * 4, (400 * png.width + x) * 4 + 3)]
    expect([png.width, png.height, at(10), at(385)]).toEqual([390, 844, [0, 0, 255], [255, 0, 0]])
  }, 40_000)
})
