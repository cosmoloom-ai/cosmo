import fs from 'node:fs'
import { expect, it } from 'vitest'
import { NOTICES, notices } from '../../scripts/notices.mjs'

it('names every package Cosmo ships, with its licence (run `node scripts/notices.mjs` after a package changed)', () => {
  expect(fs.readFileSync(NOTICES, 'utf8')).toBe(notices())
})
