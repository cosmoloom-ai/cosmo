import { describe, expect, it } from 'vitest'
import { tomlString, setString, removeKey } from '../../src/core/toml_edit'

const CODEX = `# my codex config
model = "gpt-5.5"   # pinned

# the tracker
[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"

[mcp_servers.linear.env]
A = "1"

# docs
[mcp_servers.docs]
command = "npx"
args = ["-y", "@upstash/context7-mcp"] # latest
env = { KEY = "v" }
`

describe('removeKey', () => {
  it.each([
    [
      'a table with its subtables and the comment above it',
      CODEX,
      ['mcp_servers', 'linear'],
      CODEX.replace(/# the tracker[\s\S]*?(?=# docs)/, ''),
    ],
    ['the last table, without a gap at the end', CODEX, ['mcp_servers', 'docs'], CODEX.replace(/\n# docs[\s\S]*/, '')],
    ['a value of an inline table', CODEX, ['mcp_servers', 'docs', 'env', 'KEY'], CODEX.replace('{ KEY = "v" }', '{  }')],
    ['an inline entry in the middle', 'a = { x = 1, y = { z = "}" }, w = [2, 3] }\n', ['a', 'y'], 'a = { x = 1, w = [2, 3] }\n'],
    ['the last inline entry', 'a = { x = 1, y = 2 }\n', ['a', 'y'], 'a = { x = 1 }\n'],
    ['dotted keys', '[s]\na.b = 1\nc = 2\na.d = 3\n', ['s', 'a'], '[s]\nc = 2\n'],
    ['dotted inline entries', 's = { a.b = 1, a.d = 3 }\n', ['s', 'a'], 's = {  }\n'],
    ['an entry of a parent table', '[mcp_servers]\nx = { command = "x" }\ny = { command = "y" }\n', ['mcp_servers', 'x'], '[mcp_servers]\ny = { command = "y" }\n'],
    ['the only table of a file', '[mcp_servers.x]\ncommand = "x"\n', ['mcp_servers', 'x'], ''],
    ['the first table, keeping the comment at the top of the file', '# mine\n[a]\nx = 1\n[b]\ny = 2\n', ['a'], '# mine\n[b]\ny = 2\n'],
    ['quoted names', '[projects."/w a"]\nt = 1\n[projects.\'C:\\x\']\nt = 2\n', ['projects', 'C:\\x'], '[projects."/w a"]\nt = 1\n'],
    ['with Windows line endings', '[a]\r\nx = 1\r\n\r\n[b]\r\ny = 2\r\n', ['a'], '[b]\r\ny = 2\r\n'],
    ['past text that looks like a table', 'a = """\n[b]\nx = "1\\""""\n[b]\nd = 1979-05-27 07:32:00\n[c]\n', ['b'], 'a = """\n[b]\nx = "1\\""""\n[c]\n'],
  ])('takes out %s', (_, text, path, expected) => {
    expect(removeKey(text, path)).toBe(expected)
  })

  it('says when there is nothing to take out', () => {
    expect(removeKey(CODEX, ['mcp_servers', 'gone'])).toBeNull()
    expect(removeKey(CODEX, ['model', 'x'])).toBeNull()
    expect(() => removeKey('not = [valid', ['a'])).toThrow()
  })
})

describe('setString', () => {
  const path = ['projects', '/w', 'trust_level']
  it.each([
    ['an empty file', '', '[projects."/w"]\ntrust_level = "trusted"\n'],
    ['a new table, after the rest', 'model = "x" # y\r\n', 'model = "x" # y\r\n\r\n[projects."/w"]\r\ntrust_level = "trusted"\r\n'],
    ['a file without a final newline', 'a = 1', 'a = 1\n\n[projects."/w"]\ntrust_level = "trusted"\n'],
    ['a value in place', '[projects.\'/w\']\ntrust_level = "untrusted" # no\nnote = 1\n', '[projects.\'/w\']\ntrust_level = "trusted" # no\nnote = 1\n'],
    ['a value of a table that is there', '[projects."/w"]\nnote = 1\n\n[b]\n', '[projects."/w"]\nnote = 1\ntrust_level = "trusted"\n\n[b]\n'],
    ['an empty table', '[projects."/w"]\n[b]\n', '[projects."/w"]\ntrust_level = "trusted"\n[b]\n'],
    ['an inline table', 'projects = { "/a" = { trust_level = "trusted" } }\n', 'projects = { "/a" = { trust_level = "trusted" }, "/w" = { trust_level = "trusted" } }\n'],
    ['an empty inline table', 'projects = {}\n', 'projects = { "/w" = { trust_level = "trusted" } }\n'],
    ['a value of an inline table', 'projects = { "/w" = { trust_level = "no" } }\n', 'projects = { "/w" = { trust_level = "trusted" } }\n'],
    ['dotted keys', '[projects]\n"/w".note = 1\n\n[b]\n', '[projects]\n"/w".note = 1\n"/w".trust_level = "trusted"\n\n[b]\n'],
    ['the same text', '[projects."/w"]\ntrust_level = "trusted"\n', '[projects."/w"]\ntrust_level = "trusted"\n'],
  ])('writes %s', (_, text, expected) => {
    expect(setString(text, path, 'trusted')).toBe(expected)
  })

  it('writes a top-level value above the tables', () => {
    expect(setString('model = "x"\n[a]\n', ['store'], 'file')).toBe('model = "x"\nstore = "file"\n[a]\n')
    expect(setString('[a]\n', ['store'], 'file')).toBe('store = "file"\n[a]\n')
  })

  it('refuses what is not a table', () => {
    expect(() => setString('projects = 3\n', path, 'trusted')).toThrow('projects is not a table')
  })
})

it('escapes strings', () => {
  expect(tomlString('a "b"\\\n\x7f')).toBe('"a \\"b\\"\\\\\\n\\u007F"')
})
