import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { linksIn, resolve, type Target } from '../../src/core/links'
import { scan, withoutPlace } from '../../src/core/links/scan'
import { useTemp } from './util/temp'
import { within } from '../limits'

const temp = useTemp()
const found = (text: string): string[] => scan(text).map(({ start, end }) => text.slice(start, end))

describe('in a line of text', () => {
  it.each([
    ['see https://example.com/a?b=1.', 'https://example.com/a?b=1'],
    ['(https://en.wikipedia.org/wiki/Rust_(language)) ok', 'https://en.wikipedia.org/wiki/Rust_(language)'],
    ['(see https://x.dev/docs)', 'https://x.dev/docs'],
    ['[docs](https://x.dev/docs), and', 'https://x.dev/docs'],
    ['"http://localhost:3000",', 'http://localhost:3000'],
    ['mailto:me@x.org!', 'mailto:me@x.org'],
    ['url=https://a.io/x', 'https://a.io/x'],
    ['Öffne HTTPS://ü.de/ß?', 'HTTPS://ü.de/ß'],
    ['error at src/main.rs:42:7: oops', 'src/main.rs:42:7'],
    ['src/a.ts(12,5): error TS1', 'src/a.ts(12,5)'],
    ['open ./a/b.txt.', './a/b.txt'],
    ['in main.rs:42 here', 'main.rs:42'],
    ['C:\\work\\app\\lib.rs:9', 'C:\\work\\app\\lib.rs:9'],
    ['[docs/guide.md#L12-L20]', 'docs/guide.md#L12-L20'],
    ["at '/etc/hosts'", '/etc/hosts'],
    ['(as in /a(b)c]).', '/a(b)c'],
    ['~/notes/ $HOME/x', '~/notes/', '$HOME/x'],
    ['worker r-mxghy4a21q is done', 'r-mxghy4a21q'],
    ['t-mx1abc9 (Fix login), t-mx1abd0.', 't-mx1abc9', 't-mx1abd0']
  ])('%s', (text, ...links) => {
    expect(found(text)).toEqual(links)
  })

  it.each(['just words here', 'https:// alone', 'xhttp://a', 'see main.rs here', 'v1.2 and e.g. this', 'a.t-mx1abc9', 'r-mxghy4a21q.log', 'see t-shirt-sizes', 'r-abc', 'a / b //', ''])(
    'none in: %s',
    (text) => {
      expect(found(text)).toEqual([])
    }
  )

  it('is found quickly, however long the line is', () => {
    const start = performance.now()
    scan('a.b/c('.repeat(20_000))
    scan('(['.repeat(20_000))
    scan(`/a${')'.repeat(40_000)}`)
    expect(performance.now() - start).toBeLessThan(within(500))
  })
})

it.each([
  ['a.rs:12:4', 'a.rs', 12, 4], ['a.rs:3-9', 'a.rs', 3, null], ['a.rs#L5-L8', 'a.rs', 5, null], ['a.rs#L5', 'a.rs', 5, null], ['a.ts(7)', 'a.ts', 7, null],
  ['C:\\x\\a.rs', 'C:\\x\\a.rs', null, null], ['C:\\x\\a.rs:4', 'C:\\x\\a.rs', 4, null], ['C:7', 'C:7', null, null]
])('%s names a place in a file', (text, file, line, column) => {
  expect(withoutPlace(text)).toEqual({ path: file, line, column })
})

describe('a link', () => {
  let file: string
  beforeEach(() => void (file = temp.write(temp.at('src', 'main ünï.rs'), 'x')))
  const opens = (line: number | null = null, column: number | null = null): Target => ({ kind: 'file', path: file, line, column })

  it('opens a file only when there is one', async () => {
    temp.write(temp.at('src', 'a.rs'), 'x')
    const a = { path: temp.at('src', 'a.rs'), column: null }
    expect(await linksIn('in src/a.rs:4 or src/b.rs:4, see r-mxghy4a21q', temp.dir)).toEqual([
      { start: 3, end: 13, target: { kind: 'file', ...a, line: 4 } }, { start: 33, end: 45, target: { kind: 'id', id: 'r-mxghy4a21q' } }
    ])
    expect(await resolve('./src/main ünï.rs#L3', temp.dir)).toEqual(opens(3))
    expect(await resolve('src/a.rs', null)).toBeNull()
    expect(await resolve(`${file}:5`, null)).toEqual(opens(5))
    expect(await resolve('https://x.io', null)).toEqual({ kind: 'url', url: 'https://x.io' })
  })

  it('opens a file URL, also one that names this computer', async () => {
    const { href } = pathToFileURL(file)
    expect(await resolve(href, null)).toEqual(opens())
    expect(await resolve(`${href}#L12`, null)).toEqual(opens(12))
    if (process.platform !== 'win32') expect(await resolve(href.replace('file://', 'file://my-mac.local'), null)).toEqual(opens())
    expect(await resolve(`${href}x`, null)).toBeNull()
    expect(await resolve('file://%zz', null)).toBeNull()
  })

  it('knows the variables a shell would', async () => {
    const note = temp.write(temp.home('note.md'), 'x')
    process.env.COSMO_TEST_PLACE = path.dirname(file)
    const target = { kind: 'file', path: note, line: null, column: null }
    expect(await resolve('~/note.md', null)).toEqual(target)
    expect(await resolve('$HOME/note.md', null)).toEqual(target)
    expect(await resolve('$COSMO_TEST_PLACE/main ünï.rs', null)).toEqual(opens())
    expect(await resolve('$PWD/src/main ünï.rs', temp.dir)).toEqual(opens())
    expect(await resolve('$COSMO_TEST_NONE/main.rs', temp.dir)).toBeNull()
    delete process.env.COSMO_TEST_PLACE
  })
})
