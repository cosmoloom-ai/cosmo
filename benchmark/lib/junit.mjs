// Test results from JUnit files, which pytest, Vitest, Mocha and node:test all write.
import { readFileSync } from 'node:fs'

const entities = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' }
const text = value => value.replace(/&(?:lt|gt|quot|apos|amp);/g, e => entities[e]).replace(/&#(x?)([0-9a-f]+);/gi, (_, hex, n) => String.fromCodePoint(parseInt(n, hex ? 16 : 10)))

const attributes = tag => Object.fromEntries([...tag.matchAll(/([\w:.-]+)="([^"]*)"/g)].map(([, key, value]) => [key, text(value)]))

// Returns { 'suite > name': 'passed' | 'failed' | 'skipped' }. Same names get a number.
export function parseJunit(xml, shorten = name => name) {
  const results = {}
  const suites = []
  let open = null
  const add = (tag, state) => {
    const { name = '', classname = '', file = '' } = attributes(tag)
    const path = [...new Set([file, ...suites, classname === 'test' ? '' : classname, name].filter(Boolean))]
    const id = shorten(path.join(' > '))
    let unique = id
    for (let n = 2; unique in results; n++) unique = `${id} #${n}`
    results[unique] = state
  }
  const body = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').replace(/<(system-out|system-err)\b[^>]*>[\s\S]*?<\/\1>/g, '')
  for (const [tag, closing, kind, , self] of body.matchAll(/<(\/?)(testsuites|testsuite|testcase|failure|error|skipped)\b((?:"[^"]*"|[^">])*?)(\/?)>/g)) {
    if (kind === 'testsuite') {
      if (closing) suites.pop()
      else if (!self) suites.push(attributes(tag).name ?? '')
    } else if (kind === 'testcase') {
      if (closing) add(open.tag, open.state)
      else if (self) add(tag, 'passed')
      else open = { tag, state: 'passed' }
    } else if (open && !closing && kind !== 'testsuites') {
      open.state = kind === 'skipped' ? 'skipped' : 'failed'
    }
    if (kind === 'testcase' && closing) open = null
  }
  return results
}

export const readJunit = (path, shorten) => parseJunit(readFileSync(path, 'utf8'), shorten)
