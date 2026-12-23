import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach } from 'vitest'

/** A new folder for every test, gone after it, with Cosmo's own folder (`config`) and the user's home (`home`) in it. */
export interface Temp {
  dir: string
  at(...names: string[]): string
  home(...names: string[]): string
  write(file: string, text: string): string
  read(file: string): string
}

export function useTemp(): Temp {
  const temp: Temp = {
    dir: '',
    at: (...names) => path.join(temp.dir, ...names),
    home: (...names) => temp.at('home', ...names),
    write(file, text) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)
      return file
    },
    read: (file) => fs.readFileSync(file, 'utf8'),
  }
  const moved = ['COSMO_CONFIG_DIR', 'COSMO_HOME_DIR'] as const
  const before = moved.map((name) => process.env[name])
  beforeEach(() => {
    temp.dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-')))
    process.env.COSMO_CONFIG_DIR = temp.at('config')
    process.env.COSMO_HOME_DIR = temp.home()
    fs.mkdirSync(temp.home())
  })
  afterEach(() => {
    moved.forEach((name, i) => (before[i] === undefined ? delete process.env[name] : (process.env[name] = before[i])))
    fs.rmSync(temp.dir, { recursive: true, force: true })
  })
  return temp
}
