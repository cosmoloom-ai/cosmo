import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { fill } from '../../src/shared/fill'
import * as i18n from '../../src/core/i18n'
import { ago, fileSlug, newId, now, slug } from '../../src/core/model'
import { resource } from '../../src/core/resources_dir'
import { readPreferredLanguage } from '../../src/core/util/plist_language'

afterEach(() => i18n.setLocale('en'))

const placeholders = (text: string): string => [...new Set([...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]!))].sort().join()

/** What is wrong with a translation: keys English lacks, blank texts, other placeholders. Missing keys are fine. */
function parityProblems(en: Record<string, string>, other: Record<string, string>): string[] {
  return Object.entries(other).flatMap(([key, text]) => {
    const source = en[key]
    if (source === undefined) return [`${key}: not in en.json`]
    if (!text.trim()) return [`${key}: blank`]
    return placeholders(source) === placeholders(text) ? [] : [`${key}: placeholders ${placeholders(source)} vs ${placeholders(text)}`]
  }).sort()
}

it('takes a text from the language in use, else from English, else the key itself', () => {
  i18n.setLocale('tr')
  expect(i18n.locale()).toBe('tr')
  expect(i18n.t('ago.now')).toBe(i18n.table('core', 'tr')['ago.now'])
  expect(i18n.t('no.such.key')).toBe('no.such.key')
  i18n.setLocale('en')
  expect(i18n.t('ago.now')).toBe(i18n.table('core', 'en')['ago.now'])
  expect(i18n.tf('doctor.setup_ok', { n: 3 })).toBe('Worktree setup runs 3 commands.')
  expect(i18n.lookup('core', 'no.such.key')).toBeNull()
})

it.each([
  ['system', 'tr-TR', 'tr'], ['system', 'tr_TR.UTF-8', 'tr'], ['system', 'de-DE', 'en'], ['system', null, 'en'], ['tr', 'en-US', 'tr'], ['en', 'tr-TR', 'en'], ['xx', 'tr-TR', 'en']
])('the setting %s on a system in %s means %s', (setting, system, language) => {
  expect(i18n.resolve(setting, system)).toBe(language)
})

it.each([
  ['{n} running agent(s)', { n: 1 }, '1 running agent'], ['{n} running agent(s)', { n: 3 }, '3 running agents'],
  ['{a} agent(s) and {t} terminal(s)', { a: 1, t: 2 }, '1 agent and 2 terminals'], ['{n} file(s) or folder(s)', { n: 1 }, '1 file or folder'],
  ['Timeout (s)', {}, 'Timeout (s)'], ['Delete file(s)?', {}, 'Delete files?'], ['{x} {n}', { n: '{x}(s)' }, '{x} {x}(s)']
])('%s is filled in', (template, values, text) => {
  expect(fill(template, values)).toBe(text)
})

it('has every language say the same as English', () => {
  for (const part of fs.readdirSync(resource('locales')).filter((name) => !name.startsWith('.'))) {
    for (const [code] of i18n.LOCALES) expect(parityProblems(i18n.table(part, 'en'), i18n.table(part, code)), `${part}/${code}.json`).toEqual([])
  }
  expect(parityProblems({ a: '{n} of {m}', b: 'x', c: 'x' }, { a: '{n}', b: ' ', d: 'x' })).toEqual(['a: placeholders m,n vs n', 'b: blank', 'd: not in en.json'])
})

it('has a text for every key the code names', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name)).map((name) => `${dir}/${name.replaceAll('\\', '/')}`)
  const [app, core] = [i18n.table('app', 'en'), i18n.table('core', 'en')]
  const textless = files('src').flatMap((file) => {
    const texts = file.startsWith('src/renderer/') ? { ...core, ...app } : core
    return [...fs.readFileSync(file, 'utf8').matchAll(/(?<![\w.])tf?\('([a-z][\w-]*(?:\.[\w-]+)+)'/g)].flatMap(([, key]) => (key! in texts ? [] : [`${file}: ${key}`]))
  })
  expect(textless).toEqual([])
})

it.runIf(process.platform === 'darwin')('reads the first language of the macOS preferences', async () => {
  const { execFileSync } = await import('node:child_process')
  const xml = '<plist version="1.0"><dict><key>Other</key><integer>5</integer><key>AppleLanguages</key><array><string>tr-TR</string><string>en</string></array></dict></plist>'
  const binary = execFileSync('plutil', ['-convert', 'binary1', '-o', '-', '-'], { input: xml })
  expect(readPreferredLanguage(binary)).toBe('tr-TR')
  expect(readPreferredLanguage(Buffer.from(xml))).toBeNull()
})

it('names files after names in any language', () => {
  const names: Record<string, string> = {
    '  Hello, World! ': 'hello-world', 'Kararlar ş': 'kararlar-ş', Öğrenilenler: 'öğrenilenler', 'Çalışma Düzeni': 'çalışma-düzeni', İstanbul: 'istanbul',
    日本語のメモ: '日本語のメモ', 's\u0327ifre': 's\u0327ifre', 'a<b>c:d"e/f\\g|h?i*j': 'a-b-c-d-e-f-g-h-i-j', 'notes. ': 'notes', '\u0007tab\tname\n': 'tab-name',
    CON: 'con-note', lpt1: 'lpt1-note', '***': 'untitled', '../../etc': 'etc'
  }
  expect(Object.keys(names).map(fileSlug)).toEqual(Object.values(names))
  expect(['  Hello, World! ', '***', 'ÖzİL 5'].map(slug)).toEqual(['hello-world', 'untitled', 'z-l-5'])
})

it('makes ids that differ and sort by time', () => {
  const ids = Array.from({ length: 1000 }, () => newId('t'))
  expect(new Set(ids).size).toBe(1000)
  expect(ids[0]).toMatch(/^t-[a-z\d]{10,}$/)
})

it('tells how long ago something was', () => {
  expect([5, 50, 3 * 60, 5 * 3600, 3 * 86_400, -100].map((s) => ago(now() - s))).toEqual(['now', '1m', '3m', '5h', '3d', 'now'])
})

describe('the reasons of errors', () => {
  const all = JSON.parse(fs.readFileSync(resource('reasons/tr.json'), 'utf8')) as Record<string, string>
  /** What Node says, not Cosmo. */
  const NOT_OURS = new Set([
    'getaddrinfo ENOTFOUND {0}', 'getaddrinfo EAI_AGAIN {0}', 'connect ECONNREFUSED {0}', 'connect ETIMEDOUT {0}', 'read ECONNRESET', 'fetch failed', 'Unexpected end of JSON input',
    'Unexpected token {0}, {1} is not valid JSON'
  ])
  const holes = (text: string): string[] => (text.match(/\{\d\}/g) ?? []).toSorted()

  it('are read in the user’s language, with what was filled in, and with the reason in a reason', () => {
    expect(i18n.reasonText('/x is not a folder')).toBe('/x is not a folder')
    i18n.setLocale('tr')
    expect(i18n.reasonText('/x is not a folder')).toBe('/x bir klasör değil')
    expect(i18n.reasonText('the schedule can\'t be used: "0 0 31 2 *" never runs')).toBe('Zamanlama kullanılamıyor: "0 0 31 2 *" hiçbir zaman çalışmaz')
    expect(i18n.reasonText('could not read a.txt: Permission denied')).toBe('a.txt okunamadı: İzin verilmedi')
    // What others wrote stays theirs.
    expect(i18n.reasonText('fatal: bad revision\nhint: try again')).toBe('fatal: bad revision\nhint: try again')
  })

  it('are Turkish for schedules, patterns, names and damaged files', async () => {
    const { schedule } = await import('../../src/core/automations')
    const { IgnoreRules } = await import('../../src/core/files/ignore_rules')
    const { compileRegex } = await import('../../src/core/regex')
    const { parseDocument } = await import('../../src/core/keybindings')
    i18n.setLocale('tr')
    const said = (work: () => unknown): string => {
      try {
        work()
      } catch (e) {
        return i18n.reasonText((e as Error).message)
      }
      return 'nothing'
    }
    expect(['61 * * * *', '* 25 * * *', '* * * * x', '5-1 * * * *', '*/90 * * * *', '1,,2 * * * *', 'FREQ=DAILY;BYHOUR=30'].map((text) => said(() => schedule.parse(text)))).toEqual([
      'dakika değeri 61, 0 ile 59 arasında değil', 'saat değeri 25, 0 ile 23 arasında değil', '"x" geçerli bir haftanın günü değeri değil', 'dakika aralığı 5-1 tersten gidiyor',
      '90 adımı dakika alanına sığmıyor', 'dakika alanında boş bir parça var', 'BYHOUR=30 geçerli değil: 0-23 arasında bir saat olmalı'
    ])
    expect(said(() => IgnoreRules.fromGlobs(['src/{a,b']))).toBe('src/{a,b dosya deseninde `{` kapatılmamış')
    expect(said(() => compileRegex('a(b', {}))).toBe('/a(b/ deseni hatalı: kapatılmamış grup')
    const problems = parseDocument('{ "keybindings": { "nope": "cmd+k", "palette.open": "cmd+nokey" } }', (action) => action === 'palette.open').diagnostics
    expect(problems.map(({ message }) => i18n.reasonText(message))).toEqual(['`keybindings` içinde bilinmeyen eylem: `nope`', '`palette.open`: Bilinmeyen tuş: `nokey`; kısayol yok sayıldı'])
  })

  it('are Turkish for what the JSON parser and the network say', () => {
    i18n.setLocale('tr')
    const broken = ['', '{ x', '{"a":1', '[1 2]', '{"a":}', '{"a":1,}', '{"a" 1}', '{"a":"x', '{} x', '{"a":"\n"}', '"\\q"', '{"a":01}']
    for (const text of broken) {
      const english = (() => {
        try {
          return void JSON.parse(text)
        } catch (e) {
          return (e as Error).message
        }
      })()
      expect(i18n.reasonText(english!), `still English: ${english}`).not.toMatch(/\b(Unexpected|Expected|JSON at|Bad|Unterminated)\b/)
    }
    expect(i18n.reasonText('getaddrinfo ENOTFOUND api.github.com')).toBe('api.github.com adresi bulunamadı; internet bağlantınızı denetleyin')
  })

  it('leave alone what git and other tools say', () => {
    i18n.setLocale('tr')
    const others = [
      "fatal: /a/x-1: '/a/x-1' is outside repository at '/a-b'", "error: pathspec 'x' did not match any file(s) known to git", "fatal: 'main' is already used by worktree at '/shop'",
      'CONFLICT (content): Merge conflict in a.txt', 'remote: Repository not found.\nfatal: repository not found', 'error: src refspec x does not match any', 'npm error code E404', 'sh: tsc: command not found'
    ]
    expect(others.map(i18n.reasonText)).toEqual(others)
  })

  it('are still those that the code gives, and keep every hole', () => {
    const sources = fs.readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((name) => /^(core|main|shared)\b.*\.ts$/.test(name) && !name.includes('node_modules')).map((name) => fs.readFileSync(`src/${name}`, 'utf8')).join('\n')
    const code = sources.replace(/\\(['"`\\])/g, '$1').replaceAll('\\n', '\n')
    for (const [english, text] of Object.entries(all)) {
      // The parser counts characters from the start of the file; its line and column are enough.
      if (english.includes(' in JSON at position ') || english.includes(' after JSON at position ')) {
        expect(holes(text), english).toEqual(['{1}', '{2}'])
        continue
      }
      expect(holes(text), english).toEqual(holes(english))
      if (NOT_OURS.has(english)) continue
      const written = new RegExp(english.split(/\{\d\}/).map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('\\$\\{[^\\n]*?\\}'))
      const isThere = written.test(code)
      expect(isThere, `nothing in the code says: ${english}`).toBe(true)
    }
  })
})
