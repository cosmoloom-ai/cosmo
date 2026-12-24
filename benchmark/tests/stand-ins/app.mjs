#!/usr/bin/env node
// Stands in for the app of Cosmo in the tests: it is there until it is asked to quit.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const file = join(process.env.COSMO_HOME_DIR, 'app')
writeFileSync(file, JSON.stringify(process.argv.slice(2)))
setInterval(() => {}, 1000)
process.on('SIGTERM', () => {
  rmSync(file)
  process.exit()
})
