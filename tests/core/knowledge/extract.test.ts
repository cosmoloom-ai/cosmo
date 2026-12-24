import { describe, expect, it } from 'vitest'
import { extract, partsOf } from '../../../src/core/knowledge/code/extract'
import { isTest, Resolver, subjectOf } from '../../../src/core/knowledge/code/resolve'
import type { LanguageId } from '../../../src/core/knowledge/code/languages'

const symbols = (path: string, text: string): string[] => extract(path, text).symbols.map(({ name, kind, line, end, parent }) => `${line}-${end} ${kind} ${parent && `${parent}.`}${name}`)

describe('what a file declares', () => {
  it('TypeScript: with its lines, its class, and the declaration without what is in it', () => {
    const text = `import { a } from './a'
export const area = (w: number, h: number): number => {
  const inner = 1
  return w * h * inner
}
export default class Shape extends Base {
  private size = 1
  draw(on: Canvas): void {
    function helper() {}
  }
}
export interface Options { name: string }
type Id = string
export enum Kind { A }
const LIMIT = 10
export async function load<T>(from: string): Promise<T> { return null! }
namespace Inner { export function deep() {} }
`
    expect(symbols('src/shape.ts', text)).toEqual(['2-5 function area', '6-11 class Shape', '8-10 function Shape.draw', '12-12 type Options', '13-13 type Id', '14-14 type Kind', '15-15 const LIMIT', '16-16 function load'])
    expect(extract('src/shape.ts', text).symbols.map(({ signature }) => signature)).toEqual([
      'export const area = (w: number, h: number): number =>', 'export default class Shape extends Base', 'draw(on: Canvas): void', 'export interface Options', 'type Id = string', 'export enum Kind', 'const LIMIT = 10',
      'export async function load<T>(from: string): Promise<T>'
    ])
  })

  it('older JavaScript and JSX', () => {
    expect(symbols('a.js', 'exports.parse = function (x) {\n  return x\n}\nLexer.prototype.next = function () {}\nmodule.exports.run = run\n')).toEqual(['1-3 function parse', '4-4 function Lexer.next', '5-5 function run'])
    expect(symbols('a.jsx', 'export const Card = ({ title }) => <b>{title}</b>\n')).toEqual(['1-1 function Card'])
  })

  it.each<[string, string, string[]]>([
    ['a.py', 'LIMIT = 3\nclass Command(Base):\n    @cached\n    def invoke(self, ctx: Context) -> int:\n        return 1\n\nasync def main(): pass\n', ['1-1 const LIMIT', '2-5 class Command', '4-5 function Command.invoke', '7-7 function main']],
    ['a.go', 'package a\nfunc (s *Srv) Run(a int) error {\n\treturn nil\n}\nfunc Top() {}\ntype T struct { a int }\n', ['2-4 function Run', '5-5 function Top', '6-6 type T']],
    ['a.rs', 'pub fn f(a: i32) -> u8 { 1 }\nstruct S { a: i32 }\nimpl S {\n  pub fn m(&self) {}\n}\nimpl T for S { fn q() {} }\n', ['1-1 function f', '2-2 class S', '4-4 function S.m', '6-6 function S.q']],
    ['A.java', 'public class A extends B {\n  private int m(int a) { return 1; }\n  A() {}\n}\n', ['1-4 class A', '2-2 function A.m', '3-3 function A.A']],
    ['a.cpp', 'int f(int a) { return 1; }\nvoid K::m() {}\nclass K { public: void m(); };\nnamespace n { char *g() { return 0; } }\n', ['1-1 function f', '2-2 function K::m', '3-3 class K', '4-4 function g']],
    ['a.php', '<?php\nfunction f($a) {}\nclass K { public function m() {} }\n', ['2-2 function f', '3-3 class K', '3-3 function K.m']],
    // Without a parser: line by line, each until the next one.
    ['Player.cs', 'public class Player : MonoBehaviour\n{\n  private async Task<int> Jump(float power)\n  {\n  }\n}\n', ['1-2 class Player', '3-7 function Jump']],
    ['player.gd', 'class_name Player\nfunc _ready():\n\tpass\n', ['1-1 class Player', '2-4 function _ready']],
    ['notes.md', '# Notes\n```sh\n# not a heading\n```\n## How to run ##\n', ['1-4 heading Notes', '5-6 heading How to run']]
  ])('%s', (path, text, found) => {
    expect(symbols(path, text)).toEqual(found)
  })

  it('takes broken code as far as it goes', () => {
    expect(symbols('a.ts', 'export function good() {}\nexport function (((\nclass Later {}\n')).toContain('1-1 function good')
    expect(extract('data.bin', '\u0000\u0001').symbols).toEqual([])
  })

  it('knows the parts of names', () => {
    expect(partsOf('parseHTMLFile_v2')).toEqual(['parse', 'html', 'file', 'v2'])
    expect(extract('a.ts', 'const maxWidth = 1').words.split(' ')).toEqual(expect.arrayContaining(['maxWidth', 'max', 'width']))
  })
})

describe('what a file uses', () => {
  const files = [
    'src/index.ts', 'src/lexer.ts', 'src/ui/button.tsx', 'src/ui/index.ts', 'src/util.js', 'app/models.py', 'app/__init__.py', 'app/db/session.py', 'pkg/store/store.go', 'pkg/store/sql.go', 'src/lib.rs', 'src/parse/mod.rs',
    'src/main/java/org/shop/Cart.java', 'include/ring.h'
  ]
  const resolver = new Resolver(new Set(files))
  it.each<[string, string, LanguageId, string | null]>([
    ['src/index.ts', './lexer', 'js', 'src/lexer.ts'],
    ['src/index.ts', './lexer.js', 'js', 'src/lexer.ts'],
    ['src/index.ts', './ui', 'js', 'src/ui/index.ts'],
    ['src/ui/button.tsx', '../util', 'js', 'src/util.js'],
    ['src/ui/button.tsx', '@/ui/button', 'js', 'src/ui/button.tsx'],
    ['src/index.ts', 'react', 'js', null],
    ['src/index.ts', '@scope/ui', 'js', null],
    ['app/db/session.py', '..models', 'python', 'app/models.py'],
    ['app/models.py', 'app.db.session', 'python', 'app/db/session.py'],
    ['app/models.py', '.', 'python', 'app/__init__.py'],
    ['cmd/main.go', 'example.com/shop/pkg/store', 'go', 'pkg/store/'],
    ['cmd/main.go', 'fmt', 'go', null],
    ['src/lib.rs', 'self::parse', 'rust', 'src/parse/mod.rs'],
    ['src/main/java/org/shop/Shop.java', 'org.shop.Cart', 'java', 'src/main/java/org/shop/Cart.java'],
    ['src/ring.c', 'ring.h', 'c', 'include/ring.h']
  ])('%s: %s', (from, spec, language, target) => {
    expect(resolver.resolve(from, spec, language)).toBe(target)
  })

  it('reads imports as they are written', () => {
    expect(extract('a.ts', `import a, { b } from './a'\nimport type {\n  C\n} from './c'\nexport * from "./d"\nconst e = await import('./e')\nimport './f.css'\nconst text = "from './no'"\n`).imports).toEqual(['./a', './c', './d', './f.css', './e'])
    expect(extract('a.py', 'from . import x, y as z\nfrom ..core.types import (\n  A,\n  B\n)\nimport os.path, sys as s\n').imports).toEqual(['.', '.x', '.y', '..core.types', '..core.types.A', '..core.types.B', 'os.path', 'sys'])
    expect(extract('a.go', 'import (\n\t"fmt"\n\tx "a/b"\n)\n').imports).toEqual(['fmt', 'a/b'])
  })

  it('tells tests from what they test', () => {
    expect(['src/lexer.test.ts', 'tests/test_lexer.py', 'pkg/lexer_test.go', 'src/LexerTest.java', 'src/latest.ts', 'src/contest/a.ts'].map(isTest)).toEqual([true, true, true, true, false, false])
    expect(['src/lexer.test.ts', 'tests/test_lexer.py', 'pkg/lexer_test.go', 'src/lexer.ts'].map(subjectOf)).toEqual(['lexer', 'lexer', 'lexer', 'lexer'])
  })
})
