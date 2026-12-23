import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Diagram, Node } from '../../src/core/diagrams/model'
import * as i18n from '../../src/core/i18n'
import * as manifest from '../../src/core/manifest'
import { Group, Manifest, Preset, Project, RULES } from '../../src/core/manifest'
import * as platform from '../../src/core/manifest/platform'
import { Fit } from '../../src/core/manifest/platform'
import { detect, listFiles, suggest } from '../../src/core/manifest/scan'
import { Store } from '../../src/core/store'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
  i18n.setLocale('en')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const project = (name: string, folder: string, preset: Preset): Project => Project.new(name, folder, [preset], [])
const codes = (m: Manifest): string[] => [...m.rules].filter(([, c]) => c.enabled).map(([code]) => code)

it('every rule has its name and summary in both languages, the English ones as agents read them', () => {
  const [en, tr] = [i18n.table('core', 'en'), i18n.table('core', 'tr')]
  for (const { code, title, summary } of RULES) {
    expect([en[`rule.${code}`], en[`rule.${code}.summary`]], code).toEqual([title, summary])
    expect(tr[`rule.${code}`], code).toBeTruthy()
    expect(tr[`rule.${code}.summary`], code).toBeTruthy()
  }
})

describe('presets', () => {
  it.each<[Preset, number]>([['web', 14], ['mobile', 22], ['desktop', 11], ['library', 12], ['cli', 8], ['embedded', 17], ['fpga', 20], ['ml', 17]])('%s switches %i rules on', (preset, n) => {
    const m = Manifest.fromPresets([preset])
    expect(codes(m)).toHaveLength(n)
    expect(Manifest.activeCount(m)).toBe(n)
  })

  it('offers the rules of a domain only with its preset', () => {
    const groups = (...presets: Preset[]): Group[] => [...new Set(Manifest.offered(Manifest.fromPresets(presets), null).map((r) => r.group))]
    expect(groups('web')).toEqual(['architecture', 'solid', 'simplicity', 'quality', 'standards'])
    expect(groups('fpga', 'mobile')).toEqual(expect.arrayContaining(['fpga', 'hls', 'mobile']))
    expect(groups('fpga')).not.toContain('embedded')
  })

  it('takes the stricter level of several', () => {
    const level = (...presets: Preset[]): string => Manifest.choiceIn(Manifest.fromPresets(presets), null, 'P-HEX').level
    expect([level('desktop'), level('web'), level('desktop', 'web'), level('web', 'desktop')]).toEqual(['recommended', 'required', 'required', 'required'])
    expect(Manifest.choiceIn(Manifest.fromPresets(['library']), null, 'P-TDD').level).toBe('required')
  })

  it('has a name for every preset and group, and every rule once', () => {
    for (const key of [...Preset.all().map(Preset.key), ...Group.all().map(Group.key)]) expect(i18n.t(key)).not.toBe(key)
    expect(new Set(RULES.map((r) => r.code)).size).toBe(60)
  })
})

describe('scopes', () => {
  const workspace = (): Manifest => ({
    ...Manifest.fromPresets(['desktop']),
    projects: [project('Apps', 'apps', 'web'), project('Firmware', 'apps/fw/**', 'embedded'), project('Gateware', './fpga/', 'fpga')],
  })

  it.each([['apps/fw/main.c', 1], ['apps/web/x.ts', 0], ['apps\\fw', 1], ['applet/x', null], ['src/main.rs', null], ['fpga', 2]])('%s belongs to %s', (file, scope) =>
    expect(Manifest.projectFor(workspace(), file)).toBe(scope))

  it.each<[string, string[], (number | null)[]]>([
    ['Fix the UART driver in apps/fw/drivers', [], [0, 1]],
    ['the gateware resets', [], [2]],
    ['gateware-tools and my_fpga', [], [0, 1, 2, null]],
    ['anything', ['fpga/top.sv', 'README.md'], [2, null]],
    ['Tidy up', [], [0, 1, 2, null]],
  ])('"%s" with %j touches %j', (text, paths, scopes) => expect(Manifest.scopesFor(workspace(), text, paths)).toEqual(scopes))

  it('gives agents the rules and the platform of what a task touches', () => {
    const m = { ...Manifest.fromPresets(['web']), projects: [project('App', 'app', 'mobile'), project('Board', 'fw', 'embedded')] }
    m.projects[0]!.note = 'Ask Ada.'
    Manifest.setChoice(m, 0, 'P-MOB-A11Y', { note: ' large text ' })
    const text = Manifest.promptFor(m, 'Fix the login screen in app/src', [])!
    expect(text).toContain('Target platform: mobile.')
    expect(text).toMatch(/### App \(`app`\)\n\nAsk Ada\.\n\nRequired:\n- \*\*/)
    expect(text).toMatch(/\(P-MOB-A11Y\): .* Project note: large text\n/)
    expect(text).not.toMatch(/P-EMB-|Everything outside/)
    expect(Manifest.promptFor(m, 'Tidy up', [])).toContain('Target platform: web + mobile.')
    expect(Manifest.promptFor(m, 'the board', [])).not.toContain('Target platform')
    expect(Manifest.promptFor(Manifest.default(), 'anything', [])).toBeNull()
    expect(Manifest.promptFor({ ...Manifest.default(), presets: ['web'] }, 'anything', [])).toBeNull()
  })

  it('writes the whole manifest as Markdown', () => {
    expect(Manifest.toMarkdown(workspace())).toMatch(/^# Manifest\n\nRequired rules are firm.*\n\nTarget platform: web \+ desktop\..*\n\n## Apps \(`apps`\)\n\nRequired:\n- \*\*Clean Architecture\*\* \(P-HEX\)/)
    expect(Manifest.toMarkdown(workspace())).toContain('## Everything outside the projects above')
    expect(Manifest.toMarkdown(Manifest.fromPresets(['cli']))).toContain('## Whole workspace')
    expect(Manifest.toMarkdown(Manifest.default())).toMatch(/No rules are set for this workspace\.\n$/)
  })
})

describe('the file', () => {
  it('keeps its shape and order', () => {
    const store = new Store(dir)
    const m = { ...Manifest.fromPresets(['cli']), projects: [project('Web App', 'web', 'web')] }
    manifest.save(store, m)
    const json = JSON.parse(store.readText('manifest.json')) as { projects: object[]; rules: Record<string, object> }
    expect(Object.keys(json)).toEqual(['presets', 'rules', 'projects'])
    expect(Object.keys(json.projects[0]!)).toEqual(['id', 'name', 'paths', 'presets', 'rules', 'note'])
    expect(Object.keys(json.rules)).toEqual(Object.keys(json.rules).sort())
    expect(json.rules['P-KISS']).toEqual({ enabled: true, level: 'required', note: '' })
    expect(manifest.load(store)).toEqual(m)
    expect(store.readText('manifest.md')).toBe(Manifest.toMarkdown(m))
    manifest.clear(store)
    expect(manifest.load(store)).toEqual(Manifest.default())
    expect(fs.existsSync(store.path('manifest.md'))).toBe(false)
  })

  it('brings older files up to date', () => {
    const old = Manifest.from({ preset: 'web_saas', rules: { 'P-STATIC-MEM': { enabled: true, level: 'required' } } })
    expect([old.presets, [...old.rules]]).toEqual([['web'], [['P-EMB-MEM', { enabled: true, level: 'required', note: '' }]]])
    expect(Manifest.from({ preset: 'free' })).toEqual(Manifest.default())
    expect(codes(Manifest.from({ presets: ['cli'] }))).toHaveLength(8)
  })

  it('reads what a newer Cosmo wrote, unknown values as the default', () => {
    const m = Manifest.from({
      presets: ['web', 'quantum'],
      rules: { 'P-HEX': { enabled: true, level: 'sacred', note: 'n' }, 'P-NEW': { enabled: true } },
      projects: [{ id: 'a', presets: ['quantum'] }],
    })
    expect(m.presets).toEqual(['web'])
    expect(m.rules.get('P-HEX')).toEqual({ enabled: true, level: 'recommended', note: 'n' })
    expect(m.rules.has('P-NEW')).toBe(true)
    expect(m.projects[0]!.id).toBe('a')
  })

  it('is never replaced when damaged', () => {
    const store = new Store(dir)
    store.ensure()
    fs.writeFileSync(store.path('manifest.json'), '{"projects": [')
    expect(() => manifest.save(store, Manifest.fromPresets(['web']))).toThrow('not valid JSON')
    expect(fs.readdirSync(store.root()).filter((f) => f.startsWith('manifest.json.corrupt-'))).toHaveLength(1)
    expect(fs.existsSync(store.path('manifest.md'))).toBe(false)
    manifest.save(store, Manifest.fromPresets(['web']))
    expect(manifest.load(store).presets).toEqual(['web'])
  })
})

describe('platforms', () => {
  const screen = (id: string, label: string, on?: string): Node => ({ id, type: 'screen', label, data: on ? { platform: on } : {} })
  const flow = (nodes: Node[], title = 'Flow'): Diagram => ({ version: 1, kind: 'ux-flow', title, nodes, edges: [] })

  it('come from the presets of every scope', () => {
    const m = Manifest.fromPresets(['library', 'web'])
    expect(Manifest.platforms(m)).toEqual(['web'])
    m.projects.push(project('App', 'app', 'mobile'))
    expect(Manifest.platforms(m)).toEqual(['web', 'mobile'])
    expect(Manifest.platforms(Manifest.fromPresets(['cli']))).toEqual([])
  })

  it('are fixed in prompts', () => {
    expect(platform.brief(['web'])).toMatch(/\*\*Web\*\*[^]*Never call the product a Mobile or Desktop product[^]*`data\.platform` to "web"/)
    expect(platform.brief(['web', 'mobile'])).toContain('("web", "mobile")')
    expect(platform.brief([])).toBe('')
  })

  it.each<[string, manifest.Platform[], string[]]>([
    ["Kullanıcı mobil uygulamayı açar ve App Store'dan indirir.", ['web'], ['mobil uygulama', 'app store']],
    ['MOBİL UYGULAMA, a mobile\n  application', ['web'], ['mobile app', 'mobil uygulama']],
    ['Runs on iOS and Android.', ['web'], ['ios', 'android']],
    ['React web uygulamasını tarayıcıda açar. Bios, mobileMenu, studios.', ['web'], []],
    ['Open the websites in a browser, TARAYICIDA', ['mobile'], ['website', 'browser', 'tarayıcı']],
    ['a mobile app', ['web', 'mobile'], []],
    ['a mobile app', [], []],
  ])('finds words of others in %j for %j', (text, platforms, found) => expect(platform.conflicts(text, platforms)).toEqual(found))

  it('put a web flow on the web', () => {
    const d = flow([screen('Login', 'Giriş'), screen('Dash', 'Ana Panel', 'mobile'), screen('Web', 'Rapor', 'web'), { id: 's', type: 'start', label: 'Start', data: {} }])
    const fit = platform.fitDiagram(d, ['web'], null)
    expect(fit).toEqual({ filled: 1, changed: 1, conflicts: [] })
    expect(d.nodes.map((n) => n.data.platform)).toEqual(['web', 'web', 'web', undefined])
    expect(Fit.warning(fit, ['web'])).toMatch(/^1 screen or client node.* now follow the Manifest \(Web\)\.$/)
    const words = platform.fitDiagram(flow([screen('Pay', 'Pay in the mobile app')]), ['web'], null)
    expect(Fit.warning(words, ['web'])).toContain('"mobile app"')
    expect(Fit.warning(platform.fitDiagram(flow([screen('Pay', 'Pay')]), ['web'], null), ['web'])).toBeNull()
  })

  it('are not guessed between two, but for the name of the file', () => {
    const nodes = (): Node[] => [screen('A', 'A'), screen('B', 'B', 'desktop')]
    const d = flow(nodes())
    expect(platform.fitDiagram(flow(nodes()), ['web', 'mobile'], null)).toMatchObject({ filled: 0, changed: 1 })
    platform.fitDiagram(d, ['web', 'mobile'], platform.fromKey('ux/checkout-mobile.cosmo.json'))
    expect(d.nodes.map((n) => n.data.platform)).toEqual(['mobile', 'web'])
    expect(platform.fromKey('.cosmo/diagrams/ux-flow.json')).toBeNull()
    expect(platform.fillMissing(flow(nodes()), ['desktop'], null)).toBe(1)
  })

  it.each([['mobile', ['web'], 'web'], ['mobile', ['desktop'], 'desktop'], ['web', ['mobile'], 'mobile'], ['tablet', ['web'], 'tablet'], ['mobile', ['web', 'mobile'], 'mobile'], ['mobile', [], 'mobile']] as const)(
    'a %s screen for %j is laid out for %s', (asked, platforms, device) => expect(platform.deviceFor(asked, platforms)).toBe(device))

  it('are checked in the text a page shows', () => {
    const page = (body: string): string => `<!DOCTYPE html><html><style>.ios{}</style><script>const android = 1 > 0;</script><!-- <b> iphone --><body class="md:flex">${body}</body></html>`
    const found = platform.checkHtml(page('<h1>Get the mobile&nbsp;app</h1>'), 'desktop', ['web'])!
    expect(found).toContain('"mobile app"')
    expect(found).not.toMatch(/ios|android|iphone/)
    expect(platform.checkHtml(page('<p>Panel</p>'), 'desktop', ['web'])).toBeNull()
    expect(platform.checkHtml(page('<p>Panel</p>'), 'mobile', ['web'])).not.toBeNull()
  })
})

describe('finding projects', () => {
  const found = (files: Record<string, string>, taken: (p: string) => boolean = () => false): string[] => {
    const d = suggest(Object.keys(files), new Map(Object.entries(files)), taken)
    return [d.root.join(), ...d.projects.map((p) => `${p.path}: ${p.presets.join()} (${p.markers.join()})`)]
  }

  it('gives one per folder with a marker', () => {
    expect(found({
      'Cargo.toml': '', 'src/main.rs': '', 'web/package.json': '{"dependencies":{"react-dom":"1"}}', 'cloud/go.mod': '', 'fw/CMakeLists.txt': '', 'fw/src/CMakeLists.txt': '',
      'fw/ld/linker.ld': '', 'fpga/rtl/top.sv': '', 'fpga/tb/top_tb.v': '', 'fpga/CMakeLists.txt': '', 'ml/pyproject.toml': 'dependencies = ["torch"]', 'ml/notebooks/a.ipynb': '', 'lab/nb/b.ipynb': '',
    })).toEqual([
      'cli', 'cloud: web (go.mod)', 'fpga: fpga (*.sv,*.v,CMakeLists.txt)', 'fw: embedded (CMakeLists.txt)', 'lab: ml (*.ipynb)', 'ml: ml (pyproject.toml)', 'web: web (package.json)',
    ])
  })

  it('tells mobile, desktop and libraries apart', () => {
    expect(found({
      'app/package.json': '{"dependencies":{"react-native":"0.76","expo":"52"}}', 'app/android/app/src/main/AndroidManifest.xml': '',
      'desk/package.json': '{"devDependencies":{"electron":"33"}}', 'flutter_app/pubspec.yaml': 'dependencies:\n  flutter:\n    sdk: flutter\n', 'dart_lib/pubspec.yaml': 'name: lib',
      'native/src/main/AndroidManifest.xml': '', 'native/src/debug/AndroidManifest.xml': '', 'tool/package.json': '{"bin":"x"}', 'odd/package.json': 'null', 'bad/package.json': '{',
    })).toEqual([
      '', 'app: mobile (package.json)', 'bad: library (package.json)', 'dart_lib: library (pubspec.yaml)', 'desk: desktop (package.json)', 'flutter_app: mobile (pubspec.yaml)',
      'native: mobile (AndroidManifest.xml)', 'odd: library (package.json)', 'tool: cli (package.json)',
    ])
    expect(found({ 'pubspec.yaml': 'flutter:', 'android/app/src/main/AndroidManifest.xml': '' })).toEqual(['mobile'])
  })

  it('takes a package with a page for an app, also without a framework', () => {
    expect(found({ 'package.json': '{"private":true,"scripts":{"start":"node src/main.js"}}', 'public/index.html': '' })).toEqual(['web'])
    expect(found({ 'shop/package.json': '{}', 'shop/index.html': '' })).toEqual(['', 'shop: web (package.json)'])
    // Others import this one, and its page only shows it; the page of that one is in its documents.
    expect(found({ 'package.json': '{"exports":"./index.js"}', 'index.html': '' })).toEqual(['library'])
    expect(found({ 'package.json': '{}', 'docs/index.html': '' })).toEqual(['library'])
  })

  it('leaves out folders that have a project', () => expect(found({ 'api/go.mod': '', 'x/go.mod': '' }, (p) => p === 'api')).toEqual(['', 'x: web (go.mod)']))

  it('reads a workspace, what is near its root first', async () => {
    const write = (file: string, text = ''): void => {
      fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true })
      fs.writeFileSync(path.join(dir, file), text)
    }
    write('zz/package.json', '{"dependencies":{"next":"1"}}')
    write('node_modules/x/package.json')
    write('.hidden/go.mod')
    write('a/b/c/d/e/deep.txt')
    write('a/b/c/d/ok.txt')
    expect(await listFiles(dir)).toEqual(['zz/package.json', 'a/b/c/d/ok.txt'])
    expect(await detect(dir, () => false)).toEqual({ root: [], projects: [{ path: 'zz', name: 'zz', presets: ['web'], markers: ['package.json'] }] })
    expect(await listFiles(path.join(dir, 'gone'))).toEqual([])
  })
})
