import { expect, it } from 'vitest'
import { joinArgs, splitArgs } from '../../src/shared/args'

it('splits a line as a program gets it', () => {
  expect(splitArgs(`  -l --rc "my file" 'a "b"' x"y z"w `)).toEqual(['-l', '--rc', 'my file', 'a "b"', 'xy zw'])
  expect(splitArgs(String.raw`C:\bin\nu.exe "C:\My Files\x" $HOME`)).toEqual([String.raw`C:\bin\nu.exe`, String.raw`C:\My Files\x`, '$HOME'])
  expect(splitArgs(`it's ""`)).toEqual([`it's`, ''])
  expect(splitArgs('')).toEqual([])
})

it('reads back what it joined', () => {
  for (const args of [[], ['-l'], ['', 'a b', `it's`, 'say "hi"', String.raw`C:\My "x"\ `, '\\\\']]) expect(splitArgs(joinArgs(args))).toEqual(args)
})
