import { root as sandbox } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { Store } from '../../src/core/store'
import type { App } from '../../src/main/app'
import { projectSettingsFeature } from '../../src/main/features/project_settings'

vi.mock('electron', () => ({ BrowserWindow: {}, dialog: {}, app: {} }))

const project = (name: string, files: Record<string, string> = {}) => {
  const root = path.join(sandbox, name)
  for (const [file, text] of Object.entries({ '.cosmo/x': '', ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  const store = new Store(root)
  const { call, live } = projectSettingsFeature({ workspaces: { get: () => ({ root, ws: { store } }) } } as unknown as App)
  return { root, call, live, file: () => JSON.parse(fs.readFileSync(path.join(root, '.cosmo/worktree.json'), 'utf8')) }
}

it.skipIf(process.platform === 'win32')('keeps a setup script whole, and what it does not know', () => {
  const { root, call, file } = project('scripts', { '.cosmo/worktree.json': '{"future": 1, "setup": ["old"], "include": [".env"]}' })
  call.setWorktree(root, { setup: 'cd web\nnpm ci' })
  expect(file()).toEqual({ future: 1, setup: ['set -e\ncd web\nnpm ci'], include: ['.env'] })
  call.setWorktree(root, { setup: '  \n' })
  expect(file()).toEqual({ future: 1, setup: [], include: ['.env'] })
})

it('takes a pasted .env, and refuses a name no variable can have', () => {
  const { root, call } = project('env')
  expect(call.addVars(root, 'A=1\nexport B="two words"\n# C=3', '')).toBe(2)
  expect(call.addVars(root, ' D ', 'x=y')).toBe(1)
  expect(() => call.addVars(root, '1BAD', 'x')).toThrow('1BAD')
  expect(call.addVars(root, 'A=1', '')).toBe(0)
})
