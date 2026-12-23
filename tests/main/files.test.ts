import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { workspace_trust } from '../../src/core/config'
import * as editor_settings from '../../src/core/editor_settings'
import { setLocale } from '../../src/core/i18n'
import { Workspace } from '../../src/core/workspace'
import { Files } from '../../src/main/files'
import { fileChanges, gitLetters } from '../../src/main/files/changes'
import { Messages } from '../../src/main/messages'
import type { OpenWorkspace, Workspaces } from '../../src/main/workspaces'
import type { Message } from '../../src/shared/app'
import type { DocumentPatch, DocumentState, Offer, Opened } from '../../src/shared/files'
import type { LiveUpdate } from '../../src/shared/ipc'

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-main-files-')))
const open: OpenWorkspace[] = []
const messages = new Messages()
const told: Message[] = []
messages.follow((message) => told.push(message))
const newFiles = (): Files => new Files(messages, () => ({ all: () => open, find: (root: string) => open.find((ws) => ws.root === root) ?? null }) as unknown as Workspaces)
let files = newFiles()

setLocale('en')
let n = 0
/** An open workspace with these files. */
async function project(content: Record<string, string>): Promise<string> {
  const root = path.join(base, `p${n++}`)
  for (const [name, text] of Object.entries(content)) put(root, name, text)
  const ws = Workspace.open(root)
  open.push({ ws, root: ws.root })
  await files.open(ws)
  return ws.root
}
function put(root: string, name: string, text: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
  fs.writeFileSync(path.join(root, name), text)
}
const disk = (root: string, name: string): string => fs.readFileSync(path.join(root, name), 'utf8')
const git = (root: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' })

beforeEach(() => {
  told.length = 0
})
afterAll(async () => {
  for (const { ws, root } of open) {
    await files.close(root, 'stop')
    ws.events.removeAllListeners()
  }
  fs.rmSync(base, { recursive: true, force: true })
})

/** An editor of the window: it sends its edits, and takes an offered text only when nobody typed since. */
class Editor {
  text = ''
  version = 0
  state: DocumentState | null = null
  offers: Offer[] = []
  opened: Opened | null = null
  error: string | null = null
  path: string
  /** Typed when an offer comes, before it is looked at. */
  typing: (() => void) | null = null
  private readonly stop: () => void
  private heard = (): void => {}

  constructor(readonly root: string, rel: string, private readonly service = files) {
    this.path = rel
    this.stop = service.documents.follow({ root, path: rel }, (update) => {
      this.take(update)
      this.heard()
    })
  }

  private take(update: LiveUpdate<Opened, DocumentPatch>): void {
    if ('error' in update) this.error = update.error.message
    else if ('set' in update) {
      this.opened = update.set
      if (update.set.kind === 'text') {
        this.text = update.set.text
        this.state = update.set.state
      }
    } else if ('state' in update.patch) this.state = update.patch.state
    else if ('moved' in update.patch) this.path = update.patch.moved
    else this.consider(update.patch.offer)
  }

  private consider(offer: Offer): void {
    this.offers.push(offer)
    this.typing?.()
    this.typing = null
    const fits = this.version === offer.over
    if (fits) {
      this.text = offer.text
      this.version++
    }
    this.document.answer(offer.id, fits ? this.version : null)
  }

  get document() {
    if (this.opened?.kind !== 'text') throw new Error('not open')
    return this.service.documents.get(this.opened.id)
  }

  type(at: number, insert: string, remove = 0): void {
    this.text = this.text.slice(0, at) + insert + this.text.slice(at + remove)
    this.document.edit(++this.version, [[at, at + remove, insert]])
  }

  async until(is: () => boolean, what = String(is)): Promise<void> {
    const late = AbortSignal.timeout(8000)
    while (!is()) {
      if (late.aborted) throw new Error(`never: ${what} (${JSON.stringify(this.state)})`)
      await new Promise<void>((go) => {
        this.heard = go
        setTimeout(go, 20)
      })
    }
  }

  isSaved = (): boolean => this.state?.saved === this.version && this.state.held === null
  close = (): void => this.stop()

  static async open(root: string, rel: string, service = files): Promise<Editor> {
    const editor = new Editor(root, rel, service)
    await editor.until(() => editor.opened !== null || editor.error !== null, 'open')
    return editor
  }
}

describe('an open file', () => {
  it('saves by itself a moment after the last edit, with its line ends and mark (E2)', async () => {
    const root = await project({ 'a.txt': '\ufeffone\r\ntwo' })
    const editor = await Editor.open(root, 'a.txt')
    expect(editor.opened).toMatchObject({ kind: 'text', text: 'one\ntwo', eol: 'crlf', read_only: false })
    editor.type(0, 'x')
    editor.type(1, 'y')
    expect(disk(root, 'a.txt')).toBe('\ufeffone\r\ntwo')
    await editor.until(editor.isSaved)
    expect(disk(root, 'a.txt')).toBe('\ufeffxyone\r\ntwo')
    // Back to what the file holds: nothing is written.
    const before = fs.statSync(path.join(root, 'a.txt')).mtimeMs
    editor.type(0, '', 1)
    editor.type(0, 'x')
    await editor.document.flush()
    expect(editor.isSaved()).toBe(true)
    expect(fs.statSync(path.join(root, 'a.txt')).mtimeMs).toBe(before)
    editor.document.setEol('lf')
    await editor.until(() => disk(root, 'a.txt') === '\ufeffxyone\ntwo')
    editor.close()
  })

  it('follows the disk while nothing is unsaved', async () => {
    const root = await project({ 'a.txt': 'one\n' })
    const editor = await Editor.open(root, 'a.txt')
    put(root, 'a.txt', 'by an agent\n')
    await editor.until(() => editor.text === 'by an agent\n')
    expect(editor.offers.map((o) => o.kind)).toEqual(['disk'])
    expect(editor.isSaved()).toBe(true)
    editor.close()
  })

  it('brings a change of someone else together with the user\'s, and writes over neither (E2)', async () => {
    const root = await project({ 'a.txt': 'a\nb\nc\nd\ne\n' })
    const editor = await Editor.open(root, 'a.txt')
    editor.type(0, 'my ')
    put(root, 'a.txt', 'a\nb\nc\nd\ntheir e\n')
    await editor.until(() => disk(root, 'a.txt') === 'my a\nb\nc\nd\ntheir e\n')
    await editor.until(editor.isSaved)
    expect(editor.text).toBe('my a\nb\nc\nd\ntheir e\n')
    // Typed at the very moment the merged text comes: both stay.
    editor.type(0, '1')
    editor.typing = () => editor.type(0, '2')
    put(root, 'a.txt', 'my a\nb\nc\nd\ntheir new e\n')
    await editor.until(() => disk(root, 'a.txt') === '21my a\nb\nc\nd\ntheir new e\n')
    editor.close()
  })

  it('waits for the user when both changed the same lines, and does what they choose (E2)', async () => {
    const root = await project({ 'a.txt': 'one\n', 'b.txt': 'one\n', 'c.txt': 'one\n' })
    const conflict = async (name: string): Promise<Editor> => {
      const editor = await Editor.open(root, name)
      editor.type(0, 'my ')
      put(root, name, 'their one\n')
      await editor.until(() => editor.state?.held === 'changed')
      expect(disk(root, name)).toBe('their one\n')
      return editor
    }
    const merged = await conflict('a.txt')
    await merged.document.merge()
    expect(merged.text).toBe('<<<<<<< Yours\nmy one\n=======\ntheir one\n>>>>>>> On disk\n')
    expect(merged.state?.held).toBe('merging')
    // Markers do not get to the disk by themselves.
    await merged.document.flush()
    expect(disk(root, 'a.txt')).toBe('their one\n')
    merged.type(0, 'both\n', merged.text.length)
    await merged.document.flush()
    expect(disk(root, 'a.txt')).toBe('both\n')
    expect(merged.isSaved()).toBe(true)

    const over = await conflict('b.txt')
    await over.document.overwrite()
    expect(disk(root, 'b.txt')).toBe('my one\n')
    const back = await conflict('c.txt')
    await back.document.reload()
    expect(back.text).toBe('their one\n')
    expect(back.isSaved()).toBe(true)
    for (const editor of [merged, over, back]) editor.close()
  })

  it('a file that is gone is not made again by itself; its text is kept as a copy when the editor goes (E1)', async () => {
    const root = await project({ 'a.txt': 'one\n' })
    const editor = await Editor.open(root, 'a.txt')
    editor.type(0, 'my ')
    fs.rmSync(path.join(root, 'a.txt'))
    await editor.until(() => editor.state?.held === 'gone')
    editor.close()
    await editor.until(() => told.length > 0, 'told')
    expect(fs.existsSync(path.join(root, 'a.txt'))).toBe(false)
    const copies = fs.readdirSync(path.join(root, '.cosmo/runs/recovered'))
    expect(copies).toHaveLength(1)
    expect(disk(root, `.cosmo/runs/recovered/${copies[0]}`)).toBe('my one\n')
    expect(told[0]!.title).toContain(copies[0])
  })

  it('unsaved text survives the editor, the workspace and Cosmo closing (E1)', async () => {
    const root = await project({ 'a.txt': 'one\n', 'b.txt': 'one\n', 'c.txt': 'one\n' })
    const [a, b] = [await Editor.open(root, 'a.txt'), await Editor.open(root, 'b.txt')]
    a.type(0, 'my ')
    a.close()
    await a.until(() => disk(root, 'a.txt') === 'my one\n')
    b.type(0, 'my ')
    put(root, 'b.txt', 'their one\n')
    await b.until(() => b.state?.held === 'changed')
    const c = await Editor.open(root, 'c.txt')
    c.type(0, 'my ')
    // Cosmo ends, and starts again.
    await files.close(root, 'leave')
    expect(disk(root, 'c.txt')).toBe('my one\n')
    expect(disk(root, 'b.txt')).toBe('their one\n')
    files = newFiles()
    await files.open(open.at(-1)!.ws)
    const again = await Editor.open(root, 'b.txt')
    expect(again.text).toBe('my one\n')
    await again.until(() => again.state?.held === 'changed')
    await again.document.overwrite()
    expect(disk(root, 'b.txt')).toBe('my one\n')
    again.close()
    // Nothing is left of the draft.
    const last = await Editor.open(root, 'b.txt')
    expect(last.isSaved()).toBe(true)
    expect(fs.readdirSync(path.join(root, '.cosmo/runs/drafts'))).toEqual([])
    last.close()
  })

  it('waits at the end for what a window that went just before is still saving (E1, U5)', async () => {
    const root = await project({ 'a.txt': 'one\n', 'b.txt': 'one\n' })
    const [a, b] = [await Editor.open(root, 'a.txt'), await Editor.open(root, 'b.txt')]
    a.type(0, 'my ')
    b.type(0, 'my ')
    fs.rmSync(path.join(root, 'b.txt'))
    await b.until(() => b.state?.held === 'gone')
    // The window goes, and Cosmo ends at once.
    a.close()
    b.close()
    await files.close(root, 'leave')
    expect(disk(root, 'a.txt')).toBe('my one\n')
    // There was nobody to tell about the copy: the next start does.
    expect(told).toEqual([])
    await files.open(open.at(-1)!.ws)
    expect(told.map((m) => m.title)).toEqual([expect.stringContaining('recovered')])
  })

  it('a copy that was made as Cosmo ended is told at the next start (E1)', async () => {
    const root = await project({ 'a.txt': 'one\n' })
    const editor = await Editor.open(root, 'a.txt')
    editor.type(0, 'my ')
    fs.rmSync(path.join(root, 'a.txt'))
    await editor.until(() => editor.state?.held === 'gone')
    await files.close(root, 'leave')
    expect(told).toEqual([])
    await files.open(open.at(-1)!.ws)
    expect(told.map((m) => m.title)).toEqual([expect.stringContaining('recovered')])
    await files.open(open.at(-1)!.ws)
    expect(told).toHaveLength(1)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file that cannot be written says why, and its text is kept', async () => {
    const root = await project({ 'dir/a.txt': 'one\n' })
    const editor = await Editor.open(root, 'dir/a.txt')
    fs.chmodSync(path.join(root, 'dir'), 0o500)
    editor.type(0, 'my ')
    await editor.until(() => editor.state?.held === 'failed')
    expect(editor.state!.problem).toBeTruthy()
    fs.chmodSync(path.join(root, 'dir'), 0o700)
    editor.type(0, 'all ')
    await editor.until(editor.isSaved)
    expect(disk(root, 'dir/a.txt')).toBe('all my one\n')
    editor.close()
  })

  it('goes on with a file that is renamed or moved with its folder', async () => {
    const root = await project({ 'src/a.txt': 'one\n' })
    const editor = await Editor.open(root, 'src/a.txt')
    editor.type(0, 'my ')
    expect(await files.documents.move(root, 'src', () => (fs.renameSync(path.join(root, 'src'), path.join(root, 'lib')), 'lib'))).toBe('lib')
    expect(editor.path).toBe('lib/a.txt')
    expect(disk(root, 'lib/a.txt')).toBe('my one\n')
    editor.type(0, 'still ')
    await editor.until(editor.isSaved)
    expect(disk(root, 'lib/a.txt')).toBe('still my one\n')
    // A move that fails leaves it where it is.
    await expect(files.documents.move(root, 'lib', () => { throw new Error('no') })).rejects.toThrow('no')
    editor.type(0, 'x')
    await editor.document.flush()
    expect(disk(root, 'lib/a.txt')).toBe('xstill my one\n')
    editor.close()
  })

  it('formats when the user saves, as one more edit, and never when it saves by itself (E3)', async () => {
    const root = await project({ 'a.ts': 'let a\n' })
    const script = path.join(root, 'format.cjs')
    fs.writeFileSync(script, "let t = ''; process.stdin.on('data', (d) => (t += d)).on('end', () => process.stdout.write(t.toUpperCase()))")
    editor_settings.update((s) => {
      s.format_on_save = true
      s.formatters = { [editor_settings.projectKey(root)]: { command: `"${process.execPath}" "${script}"`, include: ['*.ts'] } }
    })
    const editor = await Editor.open(root, 'a.ts')
    editor.type(0, 'x ')
    await editor.document.flush()
    expect(disk(root, 'a.ts')).toBe('x let a\n')
    await editor.document.save()
    expect(editor.offers.at(-1)).toMatchObject({ kind: 'formatted', text: 'X LET A\n' })
    expect(disk(root, 'a.ts')).toBe('X LET A\n')
    // One that prints nothing does not empty the file, and says so.
    fs.writeFileSync(script, '')
    editor.type(0, 'y ')
    await expect(editor.document.save()).rejects.toThrow('Formatter failed, saved without formatting')
    expect(disk(root, 'a.ts')).toBe('y X LET A\n')
    editor_settings.update((s) => {
      s.format_on_save = false
      s.formatters = {}
      s.insert_final_newline = true
    })
    editor.type(editor.text.length - 1, '', 1)
    await editor.document.save()
    expect(editor.text).toBe('y X LET A\n')
    editor_settings.update((s) => void (s.insert_final_newline = false))
    editor.close()
  })

  it('tells what has no text: folders, binary, large and missing files, and those of others', async () => {
    const root = await project({ 'dir/a': '' })
    put(root, 'b.bin', new Uint8Array([1, 0, 2]))
    put(root, 'large.log', 'line\n'.repeat(1_100_000))
    put(root, 'latin.txt', Buffer.from('caf\xe9', 'latin1'))
    const kinds = await Promise.all(['dir', 'b.bin', 'large.log', 'none', 'latin.txt', '../x'].map((name) => Editor.open(root, name)))
    expect(kinds.map((e) => e.opened?.kind ?? e.error)).toEqual(['folder', 'binary', 'large', 'missing', 'text', expect.any(String)])
    const large = kinds[2]!.opened as { head: string; size: number }
    expect([large.size, large.head.length, large.head.endsWith('line')]).toEqual([5_500_000, expect.any(Number), true])
    expect(kinds[4]!.opened).toMatchObject({ read_only: true })
    for (const editor of kinds) editor.close()
  })
})

describe('what git says', () => {
  it('letters for the tree and the changed lines of a file', async () => {
    const root = await project({ 'a.ts': '1\n2\n3\n4\n5\n', 'b.ts': 'x\n', 'sub/c.ts': 'c\n', '.gitignore': '.cosmo/\n' })
    git(root, 'init', '-q')
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'first')
    put(root, 'a.ts', '1\nnew\n3\n5\n6\n7\n')
    put(root, 'new/x.ts', '')
    fs.rmSync(path.join(root, 'b.ts'))
    // Not before the user trusts the project: its own git config could start programs.
    expect(await gitLetters(root)).toEqual({})
    workspace_trust.setTrusted(root, true)
    expect(await gitLetters(root)).toEqual({ 'a.ts': 'M', 'b.ts': 'D', 'new/': 'U' })
    expect(await fileChanges(root, 'a.ts')).toEqual({
      added: 3, removed: 2,
      hunks: [{ line: 2, lines: 1, old: ['2'] }, { line: 4, lines: 0, old: ['4'] }, { line: 5, lines: 2, old: [] }]
    })
    expect(await fileChanges(root, 'new/x.ts')).toEqual({ added: 0, removed: 0, hunks: [] })
    // A project that is a folder of a repository.
    const ws = Workspace.open(path.join(root, 'sub'))
    put(root, 'sub/c.ts', 'changed\n')
    expect(await gitLetters(ws.root)).toEqual({ 'c.ts': 'M' })
  })
})

describe('the names for Quick Open', () => {
  it('come while they are listed, also for the first question, ignored ones last (E8)', async () => {
    const root = await project({ 'src/main.ts': '', 'src/zqx.ts': '', '.gitignore': 'dist\n.cosmo\n', 'dist/zqx.js': '' })
    const { ws } = open.at(-1)!
    const heard: string[] = []
    const stop = files.index.on('change', (of) => heard.push(of))
    expect(files.index.find(ws, 'zqx', [])).toEqual({ files: [], ignored: [], reading: true })
    while (!files.index.find(ws, 'zqx', []).ignored.length) await new Promise((go) => setTimeout(go, 10))
    expect(heard).toContain(root)
    expect(files.index.find(ws, 'zqx', [])).toEqual({ files: ['src/zqx.ts'], ignored: ['dist/zqx.js'], reading: false })
    // Without a query: what was opened lately first, and nothing ignored.
    expect(files.index.find(ws, '', ['src/zqx.ts', 'gone.ts'])).toMatchObject({ files: ['src/zqx.ts', '.gitignore', 'src/main.ts'], ignored: [] })
    stop()
  })
})
