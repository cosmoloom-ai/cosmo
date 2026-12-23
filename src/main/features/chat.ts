import fsp from 'node:fs/promises'
import path from 'node:path'
import { BrowserWindow, dialog } from 'electron'
import { homeFor } from '../../core/accounts'
import { AppConfig } from '../../core/config'
import { type AgentKind, AgentKind as Kind } from '../../core/providers'
import * as files from '../../core/files'
import { repository } from '../../core/git/places'
import { newId } from '../../core/model'
import { Places, slashItems } from '../../core/session/composer'
import { type Mention, mentionEntries, rankMentions, type SlashItem } from '../../core/session/composer_text'
import { transcriptPathIn } from '../../core/session/claude'
import { parseCommand } from '../../core/session/fork'
import { subagentChat, subagents } from '../../core/session/history'
import type { Spent } from '../../core/session/usage_ledger'
import { inside } from '../../core/util/paths'
import type { Recipient } from '../../shared/launch'
import type { ChatAbout, SessionKey, SubagentKey, SubagentState } from '../../shared/session'
import type { App } from '../app'
import { snapshot } from '../ipc/live'

/** A list of files is good for this long: the user types a name, letter by letter. */
const LIST_MS = 10_000
const MENTIONS = 30
/** Pictures larger than this are of no use to an agent. */
const LARGEST_ATTACHMENT = 20 * 1024 * 1024
/** How often the record of a helper on screen is looked at. */
const LOOK_MS = 1500
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i

/** New sessions of `agent` get no terminal. */
const isConnected = (config: Readonly<AppConfig>, agent: AgentKind): boolean => Kind.spec(agent).connection !== null && !AppConfig.provider(config, agent).in_terminal

/** What the message box of a session needs: commands, files to name, files to attach. And going back or aside in a chat. */
export const chatFeature = (app: App) => {
  const runOf = ({ root, id }: SessionKey) => {
    const run = app.sessions.run(root, id)
    if (!run) throw new Error('this session is gone')
    return { ...run, cwd: run.cwd || root }
  }
  const of = ({ root }: SessionKey) => app.sessions.of(root)
  /** Who gets the message, and the folder they work in. */
  const recipientOf = ({ root, id, agent, cwd }: Recipient) => (agent ? { id, agent, cwd: cwd ?? app.workspaces.get(root).root } : runOf({ root, id }))

  let listed: { cwd: string; at: number; entries: Promise<Mention[]> } | null = null
  const entriesOf = (cwd: string): Promise<Mention[]> => {
    if (listed?.cwd !== cwd || Date.now() - listed.at > LIST_MS) {
      listed = { cwd, at: Date.now(), entries: files.list(cwd).then((found) => mentionEntries(found.filter((entry) => !entry.dir).map((entry) => entry.path))) }
    }
    return listed.entries
  }
  const subagentOf = async (key: SubagentKey) => {
    const run = runOf(key)
    if (run.chat_source !== 'claude_transcript' || !run.session) return null
    const transcript = transcriptPathIn(homeFor('claude', of(key).accountId(key.id)), run.cwd, run.session)
    return (await subagents(transcript)).find(({ tool_use }) => tool_use === key.tool) ?? null
  }

  return {
    call: {
      /**
       * What the user wrote: a message, or a command of the chat itself (`/fork`, `/btw question`, `/exit`). Returns the session to look at
       * now, when that is another one.
       */
      async say(key: SessionKey, words: string, steer: boolean): Promise<string | null> {
        const command = parseCommand(words)
        if (command?.kind === 'fork') return of(key).fork(key.id)
        if (command?.kind === 'side') return of(key).sideChat(key.id, command.value)
        if (command?.kind === 'exit') of(key).stop(key.id)
        else of(key).sendFromChat(key.id, words, steer)
        return null
      },
      /** What `/` offers in this session. */
      slash: (key: Recipient): Promise<SlashItem[]> => {
        const { agent, cwd } = recipientOf(key)
        // A new session has told nothing yet.
        const connected = key.agent ? (isConnected(app.settings.get(), agent) ? { told: null } : null) : of(key).offered(key.id)
        return slashItems(agent, Places.user(cwd), connected)
      },
      /** Files and folders that fit what follows `@`. */
      mentions: async (key: Recipient, query: string): Promise<Mention[]> => rankMentions(query, await entriesOf(recipientOf(key).cwd), MENTIONS),
      /** Keeps a pasted or dropped file where the agent can read it; its path. */
      async attach(key: Recipient, name: string, bytes: Uint8Array): Promise<string> {
        if (bytes.byteLength > LARGEST_ATTACHMENT) throw new Error(`${name} is larger than 20 MB`)
        const dir = path.join(app.workspaces.get(key.root).ws.store.runsDir(), `${recipientOf(key).id}.files`)
        await fsp.mkdir(dir, { recursive: true })
        const file = path.join(dir, `${newId('f')}${path.extname(name).replace(/[^.\w]/g, '')}`)
        await fsp.writeFile(file, bytes)
        return file
      },
      /** A picture that goes with a message, to show it. */
      async picture(_key: SessionKey, file: string): Promise<Uint8Array> {
        if (!PICTURE.test(file) || (await fsp.stat(file)).size > LARGEST_ATTACHMENT) throw new Error('not a picture')
        return fsp.readFile(file)
      },
      /** Files the user picks; those of the session's folder by their short path. */
      async pick(key: Recipient): Promise<string[]> {
        const { cwd } = recipientOf(key)
        const { filePaths } = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { defaultPath: cwd, properties: ['openFile', 'multiSelections'] })
        return filePaths.map((file) => (inside(file, cwd) ? path.relative(cwd, file).replaceAll(path.sep, '/') : file))
      },

      /** What can change while the agent runs; the rest holds from its next start. */
      liveChange: (key: SessionKey) => of(key).canChangeLive(key.id),
      /** What a chat can do besides going on. */
      about(key: SessionKey): ChatAbout {
        const [orchestrator, fork] = [of(key), of(key).canFork(key.id)]
        return { fork, rewind: fork && runOf(key).can.rewind, account: orchestrator.accountId(key.id), repository: repository(runOf(key).cwd) !== null }
      },
      spent: (key: SessionKey): Promise<Spent | null> => of(key).spent(key.id),
      fork: (key: SessionKey, seq: number | null): Promise<string> => of(key).fork(key.id, seq),
      rewindCheck: (key: SessionKey, seq: number) => of(key).rewindCheck(key.id, seq),
      rewind: (key: SessionKey, seq: number, withFiles: boolean): Promise<string> => of(key).rewind(key.id, seq, withFiles),
      /** Once the user has signed in: what they said last goes to the agent again. */
      again(key: SessionKey): void {
        const said = of(key).chat(key.id)?.entries.findLast(({ item }) => item.type === 'user_message')
        if (said?.item.type === 'user_message') of(key).sendFromChat(key.id, said.item.text, false)
        else of(key).restart(key.id)
      }
    },
    live: {
      /** A helper the agent started by itself, which has no session here: Claude keeps a record of each. null: there is none yet. */
      subagent: snapshot<SubagentKey, SubagentState | null>(async (key) => {
        const found = await subagentOf(key)
        return found && { title: found.description, type: found.agent_type, model: found.model, entries: await subagentChat(found.path) }
      }, (key, changed) => {
        // Its record is somewhere in Claude's folders, and only its size tells that it goes on.
        let size = -1
        const timer = setInterval(async () => {
          const found = await subagentOf(key)
          const now = found ? (await fsp.stat(found.path).catch(() => null))?.size ?? -1 : -1
          if (now !== size) changed()
          size = now
        }, LOOK_MS)
        return () => clearInterval(timer)
      })
    }
  }
}
