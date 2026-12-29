import { expect, it } from 'vitest'
import { programOf } from '../../src/main/ports'

it.each([
  ['node', 'node /shop/node_modules/.bin/vite --port 5173', 'vite', 'node'],
  ['node.exe', '"C:\\Program Files\\nodejs\\node.exe" "C:\\shop\\node_modules\\vite\\bin\\vite.js"', 'vite', 'node'],
  ['node.exe', 'node  C:\\shop\\api\\dist\\index.js', 'api', 'node'],
  ['python3.12', 'python3.12 -m http.server 8000', 'http.server', 'python3.12'],
  ['postgres.exe', 'C:\\pg\\bin\\postgres.exe -D C:\\data', 'postgres', null],
  ['node.exe', '', 'node', null]
])('a server is called by what it runs, on Windows too (P22): %s, %s', (process, command, program, runtime) => {
  expect(programOf({ process, command })).toEqual({ program, runtime })
})
