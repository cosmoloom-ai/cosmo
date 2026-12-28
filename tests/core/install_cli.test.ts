import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { folder } from './util/sandbox'
import { SH, WINDOWS } from './util/windows'
import { scripts } from '../../src/core/install_cli'

const WORDS = ['ask', 'two words', 'say "hi" & go', "it's 50% of %PATH% $HOME", 'line 1\nline 2', '']

it('the command is found by its bare name in a Unix shell, also in the one agents use on Windows, and gets its words as they are (A28)', () => {
  const bin = folder("it's a bin")
  const code = path.join(bin, 'cli.js')
  fs.writeFileSync(code, 'console.log(JSON.stringify([process.argv.slice(2), process.env.ELECTRON_RUN_AS_NODE]))')
  for (const [name, text] of Object.entries(scripts(process.execPath, code, WINDOWS))) fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 })
  const said = execFileSync(SH, ['-c', 'cosmo "$@"', 'sh', ...WORDS], { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, encoding: 'utf8' })
  expect(JSON.parse(said)).toEqual([WORDS, '1'])
})

it('Windows has it for its own shells, too', () => {
  const both = scripts('C:\\100% Cosmo\\Cosmo.exe', 'C:\\100% Cosmo\\cli.js', true)
  expect(Object.keys(both)).toEqual(['cosmo', 'cosmo.cmd'])
  expect(both['cosmo.cmd']).toContain('"C:\\100%% Cosmo\\Cosmo.exe" "C:\\100%% Cosmo\\cli.js" %*')
  expect(both.cosmo).toContain("exec 'C:/100% Cosmo/Cosmo.exe' 'C:/100% Cosmo/cli.js' \"$@\"")
})
