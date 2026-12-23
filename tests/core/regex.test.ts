import { describe, expect, it } from 'vitest'
import { compileRegex, escapeRegex, wholeWord } from '../../src/core/regex'

const first = (pattern: string, text: string, options = {}): string | null => compileRegex(pattern, options).exec(text)?.[0] ?? null

describe('patterns', () => {
  it('mean what they mean to ripgrep', () => {
    const cases: [pattern: string, text: string, found: string | null][] = [
      ['a.c', 'xabcx', 'abc'],
      ['a.c', 'a\nc', null],
      ['a.c', 'a\rc', 'a\rc'],
      ['(?s)a.c', 'a\nc', 'a\nc'],
      ['^b', 'a\nb', null],
      ['(?m)^b$', 'a\nb\nc', 'b'],
      ['b$', 'b\n', null],
      ['(?i)straße|x', 'STRASSE X', 'X'],
      ['(?i)hello', 'HeLLo', 'HeLLo'],
      ['a(?i)b|c', 'aB', 'aB'],
      ['a(?i)b|c', 'C', 'C'],
      ['a(?i)b|c', 'AB', null],
      ['(a(?i)b)c', 'aBc', 'aBc'],
      ['(a(?i)b)c', 'aBC', null],
      ['(?i:a)b', 'Ab', 'Ab'],
      ['(?i)a(?-i)b', 'AB', null],
      ['(?x) a  b # both', 'ab', 'ab'],
      ['[\\x{2800}-\\x{28FF}] ', '⠋ x', '⠋ '],
      ['\\x41\\u0042\\U00000043', 'ABC', 'ABC'],
      ['\\w+', 'ürün_1!', 'ürün_1'],
      ['\\d', '٣', '٣'],
      ['[^\\w\\s]', 'a ü-', '-'],
      ['\\bürün\\b', 'bir ürün var', 'ürün'],
      ['\\bün\\b', 'ürün', null],
      ['\\Aab\\z', 'ab', 'ab'],
      ['[[:alpha:]_]+', '1ab_c', 'ab_c'],
      ['[[:^digit:]]', '1a', 'a'],
      ['[a-z&&[^aeiou]]+', 'aeixyz', 'xyz'],
      ['[a-z--b]+', 'bac', 'ac'],
      ['[]a]+', 'x]a', ']a'],
      ['[^]a]', ']ab', 'b'],
      ['[a-]+', 'x-a', '-a'],
      ['[◐◓\\/|\\\\-]', '-', '-'],
      ['[(){}.$^*+?|/&!#%,:;<=>@`~"\']+', 'a(){}.$^*+?|/&!#%,:;<=>@`~"\'b', '(){}.$^*+?|/&!#%,:;<=>@`~"\''],
      ['\\-\\"\\ \\#\\/', '-" #/', '-" #/'],
      ['a]b', 'a]b', 'a]b'],
      ['a{2}b{1,}c{,2}', 'aabbcc', 'aabbcc'],
      ['a+?', 'aaa', 'a'],
      ['\\p{Lu}\\pL', 'xAb', 'Ab'],
      ['\\p{greek}+\\p{^greek}', 'aβγz', 'βγz'],
      ['', 'abc', ''],
    ]
    for (const [pattern, text, found] of cases) expect(first(pattern, text), `${pattern} in ${JSON.stringify(text)}`).toBe(found)
  })

  it('name their groups either way', () => {
    expect(compileRegex('(?P<a>x)(?<b>y)').exec('xy')?.groups).toEqual({ a: 'x', b: 'y' })
  })

  it('say what is wrong', () => {
    const bad = ['(', ')', '[a', 'a{', '\\', '\\1', '\\y', '(?=x)', '(?<!x)', '*a', 'a{3,1}', '\\p{Nonsense}', '(?U)a', '[[:nope:]]']
    for (const pattern of bad) expect(() => compileRegex(pattern), pattern).toThrow(`bad pattern /${pattern}/: `)
  })

  it('match texts and whole words', () => {
    const text = 'a.b*(c) [x] {1} ü$ "q" -'
    expect(first(escapeRegex(text), `>${text}<`)).toBe(text)
    expect(first(escapeRegex('a.b'), 'axb')).toBeNull()
    expect(first(wholeWord('ün'), 'ürün')).toBeNull()
    expect(first(wholeWord('ürün'), 'bir ürün')).toBe('ürün')
    expect(first(wholeWord('-x'), 'a -x'), 'an edge that is no letter').toBe('-x')
    expect(first(wholeWord('a|b'), 'ab b')).toBe('b')
    expect(first('B', 'ab', { ignoreCase: true })).toBe('b')
  })
})
