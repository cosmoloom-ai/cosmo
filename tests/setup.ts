import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, vi } from 'vitest'
import { clear, PATIENCE_MS } from './limits'

// Windows may name the temporary folder in the short old way (`RUNNER~1`), and Cosmo by its real name.
if (process.platform === 'win32') process.env.TEMP = process.env.TMP = fs.realpathSync.native(os.tmpdir())

// No test may ever reach the user's own settings or home folder, also one that forgets to say where its are.
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-t-')))
process.env.COSMO_CONFIG_DIR = path.join(dir, 'config')
process.env.COSMO_HOME_DIR = path.join(dir, 'home')
process.env.COSMO_ELECTRON_DATA_DIR = path.join(dir, 'electron')
process.env.COSMO_TEST = '1'
// Where the computer has it set, it would be passed on to agents and looked at for theirs.
delete process.env.XDG_CONFIG_HOME
fs.mkdirSync(process.env.COSMO_HOME_DIR)
afterAll(() => clear(dir))

// vitest gives these a second, and has no setting for it as it has for `expect.poll`.
const { waitFor, waitUntil } = vi
const patient = (options: Parameters<typeof waitFor>[1]) => (typeof options === 'number' ? options : { timeout: PATIENCE_MS, ...options })
vi.waitFor = (check, options) => waitFor(check, patient(options))
vi.waitUntil = (check, options) => waitUntil(check, patient(options))
