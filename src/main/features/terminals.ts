import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { BrowserWindow, dialog, shell } from 'electron'
import * as home from '../../core/home'
import { Pane, paneSession } from '../../core/panes'
import type { ViewMessage } from '../../core/term'
import { quotePaths } from '../../core/term'
import type { QuickCommand, ShellChoice } from '../../core/term_settings'
import * as term_settings from '../../core/term_settings'
import type { Spot, TabLook } from '../../core/shells'
import * as links from '../../core/links'
import * as plugin_runtime from '../../core/plugin_runtime'
import { shellCommand } from '../../core/plugins'
import { childEnv } from '../../core/process'
import * as project_env from '../../core/project_env'
import { Home } from '../../core/user_plugins'
import { inside } from '../../core/util/paths'
import { FLOATING, type LayoutEdit, type LinkTarget, type TerminalKey, type TerminalList, type TextLink } from '../../shared/terminals'
import type { App } from '../app'
import { snapshot, stream } from '../ipc/live'
import { editorCommand, openOutside, removeScrollback, writeScrollback } from '../terminals/scrollback'
import { text, why } from '../text'
import { openOutside as openAddress } from '../windows'

/** How far a key moves a divider: a twentieth of its split. */
const KEY_STEP = 0.05
/** Pictures dropped or pasted into a terminal are at most this large. */
const LARGEST_PICTURE = 32 * 1024 * 1024
const PICTURES = /^(png|jpe?g|gif|webp)$/

/** A terminal shown at one place; the same one can be shown twice. */
export interface ScreenKey extends TerminalKey {
  view: string
}

/** An action of a plugin, as a menu shows it. */
export interface PluginChoice {
  id: string
  title: string
}

/** The terminals: shells in tabs and splits, sessions' own terminals, and the floating ones. */
export const terminalsFeature = (app: App) => {
  const { terminals } = app
  const of = (root: string) => terminals.of(root)
  const viewers = new Map<string, (seq: number) => void>()
  const paste = (key: TerminalKey, data: string): void => {
    if (paneSession(key.id) === null) of(key.root).paste(key.id, data)
    else terminals.session(key)?.paste(data)
  }

  return {
    call: {
      open: (root: string, how: { folder?: string | null; shell?: ShellChoice | null; beside?: Spot | null } = {}): string => terminals.create(root, how),
      /** A folder the user picks for a terminal; null: none. */
      async chooseFolder(root: string): Promise<string | null> {
        const { filePaths } = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { defaultPath: root || home.dir(), properties: ['openDirectory', 'createDirectory'] })
        return filePaths[0] ?? null
      },
      /** Shows an agent's session among the terminals; the id of its pane. */
      showSession: (root: string, run: string, beside: Spot | null): string => of(root).showSession(run, beside),
      quick: (root: string, command: QuickCommand, into: string | null): string => terminals.quick(root, command, into),
      /** Closes terminals of one tab. What `undo` takes, for a while; null: nothing to undo. */
      close: (root: string, ids: string[]): number | null => terminals.setAside(root, ids),
      undo(undo: number): void {
        if (!terminals.bringBack(undo)) throw new Error(text('undo.gone'))
      },
      /** Tries again after its shell did not start. */
      retry: (root: string, id: string): void => void of(root).retry(id),

      rename: (root: string, id: string, name: string | null): void => of(root).rename(id, name),
      dress: (root: string, id: string, look: { [Key in keyof TabLook]: TabLook[Key] | null }): void => void of(root).dress(id, look),
      moveTab: (root: string, id: string, to: number): void => void of(root).moveTo(id, to),
      /** Beside another, or (null) into a tab of its own. */
      movePane: (root: string, id: string, to: Spot | null): void => void of(root).movePane(id, to),
      moveToWorkspace(root: string, id: string, to: string): void {
        if (!terminals.moveToWorkspace({ root, id }, to)) throw new Error(text('term.move_not_now'))
      },
      arrange: (root: string, id: string, edit: LayoutEdit): void => void of(root).editLayout(id, (layout) => arrange(layout, id, edit)),

      /** Which terminal the user looks at; null: none of this workspace. */
      look: (root: string, id: string | null): void => terminals.look(root, id),
      seen: (view: string, seq: number): void => viewers.get(view)?.(seq),
      resize: (key: TerminalKey, cols: number, rows: number, cellWidth: number, cellHeight: number): void => terminals.session(key)?.resizePx(cols, rows, cellWidth, cellHeight),
      input(key: TerminalKey, data: string | Uint8Array): void {
        if (paneSession(key.id) === null) of(key.root).input(key.id, data)
        else terminals.session(key)?.input(data)
      },
      paste,
      /** Dropped or copied files, as the shell reads their names. */
      pasteFiles(key: TerminalKey, files: string[]): void {
        const quoted = quotePaths(files, process.platform === 'win32')
        if (quoted === null) throw new Error(text('term.bad_path'))
        paste(key, quoted)
      },
      /** Keeps a picture that has no file of its own; where. */
      async keepPicture(key: TerminalKey, bytes: Uint8Array, type: string): Promise<string> {
        if (!PICTURES.test(type) || bytes.length > LARGEST_PICTURE) throw new Error(text('term.bad_picture'))
        const folder = path.join(key.root === FLOATING ? terminals.folder(key) : app.workspaces.get(key.root).ws.store.runsDir(), 'pasted')
        await fs.mkdir(folder, { recursive: true })
        const file = path.join(folder, `picture-${crypto.randomUUID().slice(0, 8)}.${type === 'jpeg' ? 'jpg' : type}`)
        await fs.writeFile(file, bytes)
        return file
      },
      /** False: a full-screen program draws its own screen. */
      clear: (key: TerminalKey): boolean => terminals.session(key)?.clearKeepLine() ?? false,
      /** Takes back what a program that crashed left behind. */
      reset: (key: TerminalKey): void => terminals.session(key)?.resetInputModes(),
      lines: (key: TerminalKey, last: number): string[] => (terminals.session(key)?.lines() ?? []).slice(-last),
      /** Opens all a terminal shows in the user's editor: a pane beside it (its id), or another app. */
      async editScrollback(key: TerminalKey): Promise<string | null> {
        const file = await writeScrollback(terminals.session(key)?.lines() ?? [])
        const editor = editorCommand(process.env)
        if (!editor || key.root === FLOATING || paneSession(key.id) !== null) {
          await openOutside(file)
          return null
        }
        const [program, args] = editor
        const id = terminals.run(key.root, terminals.folder(key), { command: [program, [...args, file]], name: text('term.edit_scrollback') }, { beside: key.id, axis: 'row', before: false })
        const stop = terminals.on('closed', (gone) => {
          if (gone.id !== id) return
          stop()
          void removeScrollback(file)
        })
        return id
      },

      /** What in a line leads somewhere. */
      links: async (key: TerminalKey, line: string): Promise<TextLink[]> => (await links.linksIn(line, terminals.folder(key))).map(({ start, end }) => ({ start, end })),
      openLink: (key: TerminalKey, link: string): Promise<LinkTarget> => openLink(app, key, link),

      /** What plugins offer for a terminal, or for the text selected in it. */
      pluginActions(selected: boolean): PluginChoice[] {
        const places = selected ? (['pane', 'selection'] as const) : (['pane'] as const)
        return plugin_runtime.runnableActions(Home.user()).filter((action) => places.some((place) => plugin_runtime.PluginAction.offeredIn(action, place)))
          .map((action) => ({ id: plugin_runtime.PluginAction.qualifiedId(action), title: action.action.title }))
      },
      runPlugin(key: TerminalKey, id: string, selection: string): void {
        plugin_runtime.invoke(plugin_runtime.findAction(Home.user(), null, id), {
          ...contextOf(key, 'menu'), terminal: { id: paneSession(key.id) ?? key.id, cwd: terminals.folder(key) }, ...(selection && { selection })
        })
      },

      /** Whether there is a screen to show: a session of an earlier Cosmo has only what was saved of it. */
      hasScreen: (key: TerminalKey): boolean => terminals.session(key) !== null,
      /** What an ended session's terminal said. */
      log: (root: string, run: string): Promise<string[]> => app.sessions.of(root).log(run),
      /** Shows a picture that was given to a terminal. */
      async openPicture(file: string): Promise<void> {
        if (!PICTURES.test(path.extname(file).slice(1).toLowerCase())) throw new Error(text('term.bad_picture'))
        const problem = await shell.openPath(file)
        if (problem) throw new Error(problem)
      },

      /** Runs a command the user bound to a key: in a new terminal (its id), beside Cosmo, or as a plugin's action. */
      runKey(root: string, index: number): string | null {
        const command = app.keys.details().commands[index]
        if (!command) return null
        if (command.plugin_action) {
          plugin_runtime.invoke(plugin_runtime.findAction(Home.user(), null, command.command), contextOf({ root, id: '' }, 'keybinding'))
          return null
        }
        if (command.in_terminal) return terminals.quick(root, { label: command.description, command: command.command, enter: true }, null)
        const [program, args] = shellCommand(command.command)
        const child = spawn(program, args, { cwd: root, env: childEnv(project_env.get(root).vars), detached: true, windowsHide: true, stdio: 'ignore', windowsVerbatimArguments: process.platform === 'win32' })
        child.on('error', (error) => app.messages.tell({ title: command.description || command.command, detail: why(error), tone: 'err' }))
        child.unref()
        return null
      },

      quickCommands: (root: string): { own: QuickCommand[]; project: QuickCommand[] } => ({
        own: term_settings.get().quick_commands, project: root === FLOATING ? [] : term_settings.projectCommands(app.workspaces.get(root).ws.store.root())
      })
    },
    live: {
      list: snapshot<string, TerminalList>((root) => terminals.list(root), (root, changed) => terminals.on('change', (at) => {
        if (at.root === root) changed()
      })),
      screen: stream<ScreenKey, null, ViewMessage>(({ view, ...key }, send) => {
        const { ack, stop } = terminals.follow(key, (message) => send({ patch: message }))
        viewers.set(view, ack)
        return () => {
          viewers.delete(view)
          stop()
        }
      })
    }
  }
}

const contextOf = ({ root }: TerminalKey, source: string): plugin_runtime.Context => (root === FLOATING ? { source } : plugin_runtime.Context.forWorkspace(root, source))

function arrange(layout: Pane, id: string, edit: LayoutEdit): boolean {
  switch (edit.kind) {
    case 'shares': {
      const pane = Pane.at(layout, edit.path)
      const children = pane && 'split' in pane.node ? pane.node.split.children : []
      if (children.length !== edit.shares.length || !edit.shares.every((share) => share > 0 && Number.isFinite(share))) return false
      children.forEach((child, i) => void (child.weight = edit.shares[i]!))
      return true
    }
    case 'resize':
      return Pane.resizeToward(layout, id, edit.dir, KEY_STEP)
    case 'swap':
      return Pane.swap(layout, id, edit.with)
    case 'equalize':
      if (edit.path) Pane.equalize(layout, edit.path)
      else Pane.equalizeAll(layout)
      return true
  }
}

/** Opens what it can here: an address in the browser, or with the plugin that takes it. A file or a session is the window's to show. */
async function openLink(app: App, key: TerminalKey, link: string): Promise<LinkTarget> {
  const target = await links.resolve(link, app.terminals.folder(key))
  if (!target) return null
  if (target.kind === 'id') return key.root !== FLOATING && app.sessions.run(key.root, target.id) ? { kind: 'session', root: key.root, id: target.id } : null
  if (target.kind === 'url') {
    if (!plugin_runtime.handleLink(Home.user(), target.url, contextOf(key, 'link_click'))) openAddress(target.url)
    return null
  }
  const root = key.root || app.workspaces.all().find(({ root }) => inside(target.path, root))?.root
  const isFile = (await fs.stat(target.path)).isFile()
  if (root && isFile) return { kind: 'file', root, path: inside(target.path, root) ? path.relative(root, target.path).replaceAll('\\', '/') : target.path, line: target.line }
  // A folder is shown, a file somewhere else too: opening it could run it.
  if (isFile) shell.showItemInFolder(target.path)
  else await shell.openPath(target.path)
  return null
}
