import fs from 'node:fs/promises'
import { BrowserWindow, dialog } from 'electron'
import * as home from '../../core/home'
import * as project_env from '../../core/project_env'
import type { ProjectEnv, Secret } from '../../core/project_env'
import { load, type SetupPolicy, updateFile } from '../../core/worktree_meta'
import { scriptCommands, scriptText, WorktreeConfig } from '../../core/worktree_setup'
import { readRepoFiles } from '../../core/worktree_setup/repo_files'
import { Emitter } from '../../core/util/emitter'
import { fields } from '../../core/util/fields'
import type { ProjectSettings, WorktreeScripts } from '../../shared/settings'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text } from '../text'

/** What one workspace gives its terminals, agents and new worktrees. */
export const projectSettingsFeature = (app: App) => {
  const changes = new Emitter<{ change: { root: string } }>()
  /** Changes the variables or the names of the secrets. */
  const edit = <T>(root: string, change: (env: ProjectEnv) => T): T => {
    const env = project_env.get(app.workspaces.get(root).root)
    const result = change(env)
    for (const [name] of env.vars) if (!isName(name)) throw new Error(text('project_env.bad_name', { name }))
    for (const { name } of env.secrets) if (!isName(name)) throw new Error(text('project_env.bad_name', { name }))
    project_env.set(root, env)
    changes.emit('change', { root })
    return result
  }
  return {
    call: {
      /** Adds the variables of a `.env` text, or `name` alone with its value. Returns how many are new or changed. */
      addVars: (root: string, name: string, value: string): number => edit(root, (env) => project_env.mergeVars(env, name.includes('=') ? project_env.parseDotenv(name) : [[name.trim(), value]])),
      setVar: (root: string, name: string, value: string): void => edit(root, (env) => {
        const known = env.vars.find(([key]) => key === name)
        if (known) known[1] = value
      }),
      removeVar: (root: string, name: string): void => edit(root, (env) => void (env.vars = env.vars.filter(([key]) => key !== name))),
      /** Adds the variables of a file the user chooses; null when they choose none. */
      async importVars(root: string): Promise<number | null> {
        const { filePaths: [file] } = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { title: text('project_env.import'), properties: ['openFile', 'showHiddenFiles'], defaultPath: root })
        if (!file) return null
        const pairs = project_env.parseDotenv(await fs.readFile(file, 'utf8'))
        return edit(root, (env) => project_env.mergeVars(env, pairs))
      },
      /** Adds a secret, or changes it. `value` goes into this computer's keychain, for one that is kept there. */
      async setSecret(root: string, secret: Secret, value: string | null): Promise<void> {
        if (!isName(secret.name)) throw new Error(text('project_env.bad_name', { name: secret.name }))
        // The value first: a secret without one would only fail later.
        if (value && secret.source === 'value') await project_env.setValue(root, secret.name, value)
        const before = edit(root, (env) => {
          const at = env.secrets.findIndex(({ name }) => name === secret.name)
          if (at < 0) env.secrets.push(secret)
          else return env.secrets.splice(at, 1, secret)[0]
        })
        if (before?.source === 'value' && secret.source !== 'value') await project_env.setValue(root, secret.name, '')
      },
      async removeSecret(root: string, name: string): Promise<void> {
        const [gone] = edit(root, (env) => {
          const found = env.secrets.filter((secret) => secret.name === name)
          env.secrets = env.secrets.filter((secret) => secret.name !== name)
          return found
        })
        if (gone?.source === 'value') await project_env.setValue(root, name, '')
      },
      /** Reads every secret now; `error` is null for one that is ready. */
      checkSecrets: (root: string): Promise<{ name: string; error: string | null }[]> => project_env.check(app.workspaces.get(root).root),
      /** Changes what Cosmo does in new worktrees of this workspace; the rest of the file stays as it is. */
      setWorktree(root: string, { setup, archive, ...change }: Partial<WorktreeScripts>): void {
        const commands = (script: string): string[] => (script.trim() ? scriptCommands(script) : [])
        const scripts = { ...(setup !== undefined && { setup: commands(setup) }), ...(archive !== undefined && { archive: commands(archive) }) }
        app.workspaces.get(root).ws.store.updateJson('worktree.json', (raw) => ({ ...fields(raw) }), (file) => void Object.assign(file, change, scripts))
        changes.emit('change', { root })
      },
      setSetupPolicy(root: string, policy: SetupPolicy): void {
        updateFile(app.workspaces.get(root).ws.store, (file) => void (file.setup = policy))
        changes.emit('change', { root })
      }
    },
    live: {
      of: snapshot<string, ProjectSettings>((root) => {
        const { ws } = app.workspaces.get(root)
        const worktree = ws.store.readJson('worktree.json', WorktreeConfig.from)
        return { shown: home.short(root), ...project_env.get(root), worktree: { ...worktree, setup: scriptText(worktree.setup), archive: scriptText(worktree.archive) }, setup_policy: load(ws.store).setup, repository: readRepoFiles(root) }
      }, (key, changed) => changes.on('change', ({ root }) => {
        if (root === key) changed()
      }))
    }
  }
}

function isName(name: string): boolean {
  try {
    project_env.checkName(name)
    return true
  } catch {
    return false
  }
}
