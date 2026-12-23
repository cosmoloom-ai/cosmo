import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { configDir } from '../../src/core/config/dir'
import { between, SharedSettings } from '../../src/core/shared_settings'

const flag = (raw: unknown): boolean => raw === true
const make = (file: string): SharedSettings<{ size: number; bold: boolean }> => new SharedSettings<{ size: number; bold: boolean }>(file, () => ({ size: 13, bold: false }), { size: between(8, 32), bold: flag })
const at = (file: string): string => path.join(configDir(), file)

it('a change that could not be saved holds, and goes into the file with the next one', () => {
  fs.mkdirSync(configDir(), { recursive: true })
  // A folder in the place of the file: nothing can be written there.
  fs.mkdirSync(path.join(at('unsaved.json'), 'x'), { recursive: true })
  const settings = make('unsaved.json')
  const seen: number[] = []
  settings.onChange(({ size }) => seen.push(size))
  expect(() => settings.update((s) => void (s.size = 20))).toThrow()
  expect(settings.get().size).toBe(20)
  expect(seen).toEqual([20])
  fs.rmSync(at('unsaved.json'), { recursive: true })
  settings.update((s) => void (s.bold = true))
  expect(JSON.parse(fs.readFileSync(at('unsaved.json'), 'utf8'))).toEqual({ size: 20, bold: true })
})

it('writes only what changed: what another Cosmo wrote meanwhile stays', () => {
  const settings = make('two.json')
  settings.update((s) => void (s.size = 99))
  expect(settings.get().size).toBe(32)
  fs.writeFileSync(at('two.json'), JSON.stringify({ size: 10, bold: false, newer: 'kept' }))
  settings.update((s) => void (s.bold = true))
  expect(JSON.parse(fs.readFileSync(at('two.json'), 'utf8'))).toEqual({ size: 10, bold: true, newer: 'kept' })
})
