/** Runs the built app as a person would use it, in throw-away folders that go when the test ends. */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { expect, inject, vi } from 'vitest'
import { AgentKind } from '../../src/core/providers'
import { launcher } from '../core/util/windows'

const electron = createRequire(import.meta.url)('electron') as string
const WINDOWS = process.platform === 'win32'
/** Windows stops the drawing of a window that others cover, and with it whatever a test waits for: many are open at once. */
const DRAWN = WINDOWS ? ['--disable-features=CalculateNativeWinOcclusion'] : []
const CONNECTED_AGENTS = AgentKind.all().filter((kind) => AgentKind.spec(kind).connection)

export interface TestApp extends AsyncDisposable {
  app: ElectronApplication
  page: Page
  /** The user's home in this test; settings are in `home/config`. */
  home: string
  /** A picture of the window, for whoever looks at it: only with `COSMO_SHOTS`, a folder. */
  shot(name: string): Promise<void>
  /** The same view light, in Turkish and in a small window; then all is as before. */
  shotOther(name: string): Promise<void>
  /** Ends the app and waits until it is gone; its home stays, to start in it again. */
  quit(): Promise<void>
  /** What was copied last: the test has a clipboard of its own. */
  copied(): Promise<string>
  /** Errors the window logged; a test ends with none. */
  errors: string[]
}

interface LaunchOptions {
  /** Fields of `app.json` and of `config.json`. Without them nothing is asked at the end, and nothing goes on after it. */
  prefs?: Record<string, unknown>
  config?: Record<string, unknown>
  /** Folders to make in the home folder, with their files; the first is opened. */
  projects?: Record<string, Record<string, string>>
  /** Stand-ins for programs (agents) by name: scripts for Node, with the arguments in `args`. The app finds no others but the system's. */
  programs?: Record<string, string>
  size?: [width: number, height: number]
  /** Puts more into the home folder before the app starts. */
  prepare?: (home: string) => void
  args?: string[]
  /** Cosmo connects to the agents directly; without it they are in their terminals, as most stand-ins expect. */
  connected?: boolean
  /** What the test types is for a Unix shell: on Windows the terminals run the one that comes with git. */
  unixShell?: boolean
  /** The user said before that they trust the projects; without it the app asks. */
  trusted?: boolean
  /** Starts again in the home of an app that was closed, as it left it. */
  home?: string
}

/** The settings of all agents with their terminals on; `more`: what a test sets besides. */
function inTerminals(more: unknown = []): object[] {
  const set = more as { kind: string }[]
  const others = set.filter(({ kind }) => !CONNECTED_AGENTS.some((one) => one === kind))
  return [...CONNECTED_AGENTS.map((kind) => ({ kind, in_terminal: true, ...set.find((one) => one.kind === kind) })), ...others]
}

/** Variables that sign agents in or point them elsewhere. */
const AGENT_VARIABLES = /^(CLAUDE|CLAUDECODE|CODEX|OPENAI|ANTHROPIC|GEMINI|GOOGLE|COPILOT|GH|GITHUB|CURSOR|GROK|XAI|KIMI|QWEN|KIRO|OPENCODE|PI|OP|AWS)(_|$)|^XDG_(CONFIG|DATA)_HOME$/

/** What npm puts on PATH for a program on Windows. Cosmo starts what it runs without cmd.exe, which would change the arguments. */
const npmShim = (script: string): string => [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*`, ''
].join('\r\n')

/** Puts Node beside the stand-ins. Its own folder stays off PATH: agents of whoever runs the tests can be in it. */
function linkNode(bin: string): void {
  if (!WINDOWS) return fs.symlinkSync(process.execPath, path.join(bin, 'node'))
  try {
    fs.linkSync(process.execPath, path.join(bin, 'node.exe'))
  } catch {
    // On another drive, or in a folder of the system.
    fs.copyFileSync(process.execPath, path.join(bin, 'node.exe'))
  }
}

/** A shell with keys to edit a line. What macOS calls `sh` is bash; on Debian and Ubuntu it is one without them. */
const SH = process.platform === 'linux' && fs.existsSync('/bin/bash') ? '/bin/bash --posix' : '/bin/sh'

/** Writes a program that runs `script` in Node. */
export function writeProgram(bin: string, name: string, script: string): void {
  const body = `const fs = require('fs'), path = require('path'), args = process.argv.slice(2)\n${script}\n`
  if (WINDOWS) {
    fs.writeFileSync(path.join(bin, `${name}.cjs`), body)
    fs.writeFileSync(path.join(bin, `${name}.cmd`), npmShim(`${name}.cjs`))
  } else fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\n${body}`, { mode: 0o755 })
}

/** Writes a Python of the environment `folder` that runs `script` in Node; returns the folder it is in. Windows takes no script for one. */
export function writePython(folder: string, script: string): string {
  const bin = path.join(folder, WINDOWS ? 'Scripts' : 'bin')
  fs.mkdirSync(bin, { recursive: true })
  if (WINDOWS) {
    fs.copyFileSync(launcher(), path.join(bin, 'python.exe'))
    fs.writeFileSync(path.join(bin, 'python.cjs'), script)
  } else fs.writeFileSync(path.join(bin, 'python'), `#!${process.execPath}\n${script}`, { mode: 0o755 })
  return bin
}

/** Git is no part of Windows: the folder on PATH that has it, and little else. */
const gitFolder = (): string[] => (process.env.PATH ?? '').split(path.delimiter).filter((dir) => dir && fs.existsSync(path.join(dir, 'git.exe'))).slice(0, 1)

// What a test prepares with git must not hang on the settings of whoever runs it: Git for Windows gives files other line ends.
process.env.GIT_CONFIG_NOSYSTEM = '1'
process.env.GIT_CONFIG_GLOBAL = path.join(os.tmpdir(), 'cosmo-no-gitconfig')

/** A program of `programs`, to be started by a test itself: the file and its first words. Node starts no `.cmd` on Windows. */
export const programIn = (home: string, name: string): [program: string, first: string[]] =>
  WINDOWS ? [process.execPath, [path.join(home, 'bin', `${name}.cjs`)]] : [path.join(home, 'bin', name), []]

/** The `cosmo` command as somebody outside of Cosmo starts it in the project `shop`: for `execFile` and `spawn`. */
export function cosmoCommand(home: string, args: readonly string[]): [program: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }] {
  const script = path.join(home, 'config/bin/cosmo')
  const cwd = path.join(home, 'shop')
  const env = { HOME: home, COSMO_HOME_DIR: home, COSMO_CONFIG_DIR: path.join(home, 'config'), COSMO_KEYCHAIN: 'memory' }
  if (!WINDOWS) return [script, [...args], { cwd, env: { ...env, PATH: '/usr/bin:/bin' } }]
  // What the script for Git Bash starts.
  const [, program, code] = /exec '(.+)' '(.+)' /.exec(fs.readFileSync(script, 'utf8'))!
  const { SystemRoot, TEMP } = process.env
  return [program!, [code!, ...args], { cwd, env: { ...env, SystemRoot, TEMP, PATH: [`${SystemRoot}\\System32`, ...gitFolder()].join(path.delimiter), ELECTRON_RUN_AS_NODE: '1' } }]
}

/** Nobody can make or change a file in `folder` as long as this is held. */
export function locked(folder: string): Disposable {
  // Everyone, by the number that is the same in every language.
  const rights = (...args: string[]): void => void spawnSync('icacls', [folder, ...args], { stdio: 'ignore', windowsHide: true })
  if (WINDOWS) rights('/deny', '*S-1-1-0:(OI)(CI)(WD,AD,DC)')
  else fs.chmodSync(folder, 0o555)
  return { [Symbol.dispose]: () => (WINDOWS ? rights('/remove:d', '*S-1-1-0') : fs.chmodSync(folder, 0o755)) }
}

/** The picture a command of Cosmo names in what it said. */
export const pictureIn = (said: string): string => /(?:[A-Z]:\\|\/)\S+\.(?:png|jpg)/.exec(said)![0]

/** Waits until the window is that wide. Windows makes it up to two points wider where 100 points are 125 pixels. */
export const isWide = (page: Page, width: number): Promise<void> => expect.poll(() => page.evaluate((width) => Math.abs(innerWidth - width) <= 2, width)).toBe(true)

/** A folder in the home of the app as Cosmo writes it; there is no `~` on Windows. */
export const shownFolder = ({ home }: { home: string }, folder: string): string => (WINDOWS ? path.join(home, folder) : `~/${folder}`)

/** Types a command into the terminal that has the keyboard. Git Bash loses the first letter after its size changed: that is a space, which changes nothing. */
export const typeLine = (page: Page, command: string): Promise<void> => page.keyboard.type(` ${command}\n`)

/** In a terminal with `unixShell`: says its folder, the way `shellPath` writes it. */
export const PWD = WINDOWS ? 'pwd -W' : 'pwd'
export const shellPath = (p: string): string => (WINDOWS ? p.replaceAll('\\', '/') : p)
/** The command `name` of a Unix system, on Windows the one that comes with git, for a line that Cosmo runs without a shell. */
export const unixCommand = (name: string): string => (WINDOWS ? `"${path.join(gitFolder()[0]!, '../usr/bin', `${name}.exe`)}"` : name)

function runGitsShell(file: string): void {
  const bash = path.join(gitFolder()[0]!, '../bin/bash.exe')
  const set = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as object) : {}
  fs.writeFileSync(file, JSON.stringify({ shell: 'custom', custom_shell: bash, shell_args: ['--posix', '--norc', '--noprofile', '-i'], ...set }))
}

/**
 * The environment of the app in a test. It must never start an agent of whoever runs the tests, nor touch their sign-ins and keychain:
 * PATH has only the stand-ins and the system's own programs, and the shell that is asked for the user's PATH says nothing. Their editor
 * stays out too: Cosmo opens files in it. So do the Android tools, which GitHub's computers have.
 */
function environment(home: string, programs: Record<string, string>): Record<string, string> {
  const bin = path.join(home, 'bin')
  fs.rmSync(bin, { recursive: true, force: true })
  fs.mkdirSync(bin)
  for (const [name, script] of Object.entries(programs)) writeProgram(bin, name, script)
  const system = WINDOWS ? [`${process.env.SystemRoot}\\System32`, process.env.SystemRoot!, `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`, ...gitFolder()] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin']
  linkNode(bin)
  if (!WINDOWS) fs.writeFileSync(path.join(bin, 'sh'), `#!/bin/sh\n[ -n "$COSMO_SHELL_ENV_PROBE" ] || exec ${SH} "$@"\n`, { mode: 0o755 })
  // Ubuntu's shell takes several pasted lines without running them, and its `ls` puts quotes around names: macOS does neither.
  fs.writeFileSync(path.join(home, 'inputrc'), 'set enable-bracketed-paste off\n')
  // Nor the user's git settings: their name, a signing key, a helper that knows their passwords. Git for Windows comes with its cache turned on.
  fs.writeFileSync(path.join(home, 'gitconfig'), `[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n${WINDOWS ? '[core]\n\tfscache = true\n' : ''}`)
  const kept = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !AGENT_VARIABLES.test(entry[0]) && !['PATH', 'EDITOR', 'VISUAL', 'ANDROID_HOME', 'ANDROID_SDK_ROOT'].includes(entry[0].toUpperCase()))
  return {
    ...Object.fromEntries(kept),
    // A packaged Cosmo listens to no variable of ours about the home folder: without this it would write into the one of whoever runs the tests.
    ...(process.env.COSMO_PACKAGED && { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local') }),
    PATH: [bin, ...system].join(path.delimiter), ...(!WINDOWS && { SHELL: path.join(bin, 'sh') }),
    ...(process.platform !== 'darwin' && { INPUTRC: path.join(home, 'inputrc'), QUOTING_STYLE: 'literal' }),
    COSMO_TEST: '1', COSMO_KEYCHAIN: 'memory', GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', COSMO_HOME_DIR: home, COSMO_CONFIG_DIR: path.join(home, 'config'), COSMO_ELECTRON_DATA_DIR: path.join(home, 'data')
  }
}

/** What is copied stays in the window: the clipboard belongs to whoever runs the tests, and to every test beside this one. */
function ownClipboard(): void {
  const kept = window as unknown as { copied: string }
  kept.copied = ''
  Object.assign(navigator.clipboard, { writeText: async (text: string) => void (kept.copied = text), readText: async () => kept.copied })
  const usual = document.execCommand.bind(document)
  document.execCommand = (command, ...more) => {
    if (command !== 'copy' && command !== 'cut') return usual(command, ...more)
    const clipboardData = new DataTransfer()
    document.activeElement!.dispatchEvent(new ClipboardEvent(command, { clipboardData, bubbles: true, cancelable: true }))
    kept.copied = clipboardData.getData('text/plain')
    return true
  }
}

/** Windows deletes no folder a program runs in, and a stand-in that waits for a word outlives the app that asked it. */
function removeHome(home: string): void {
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  } catch (error) {
    if (!WINDOWS) throw error
    const left = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${path.basename(home)}*' } | ForEach-Object { Stop-Process -Force -Id $_.ProcessId }`
    spawnSync('powershell.exe', ['-NoProfile', '-Command', left], { stdio: 'ignore', windowsHide: true })
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

/** `await using it = await launch()`: closed and cleaned up when the test ends. */
export async function launch({ prefs = {}, config = {}, projects = {}, programs = {}, size = [1440, 900], args = [], trusted = false, connected = false, unixShell = false, prepare, home: left }: LaunchOptions = {}): Promise<TestApp> {
  const home = left ?? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-app-')))
  if (!left) {
    fs.mkdirSync(path.join(home, 'config'))
    fs.writeFileSync(path.join(home, 'config/app.json'), JSON.stringify({ onboarding: 'done', tips_seen: ['palette', 'jump', 'history', 'cli'], ask_to_quit: false, ...prefs }))
    fs.writeFileSync(path.join(home, 'config/config.json'), JSON.stringify({ locale: 'en', keep_running_in_background: false, ...config, ...(!connected && { providers: inTerminals(config.providers) }) }))
    for (const [name, files] of Object.entries(projects)) {
      for (const [file, text] of Object.entries({ 'README.md': `# ${name}\n`, ...files })) {
        fs.mkdirSync(path.dirname(path.join(home, name, file)), { recursive: true })
        fs.writeFileSync(path.join(home, name, file), text)
      }
    }
    if (trusted) fs.writeFileSync(path.join(home, 'config/workspace-trust.json'), JSON.stringify({ trusted: Object.keys(projects).map((name) => path.join(home, name)) }))
    prepare?.(home)
    if (unixShell && WINDOWS) runGitsShell(path.join(home, 'config/terminal.json'))
  }
  const [first] = Object.keys(projects)
  const app = await _electron.launch({
    executablePath: process.env.COSMO_PACKAGED ?? electron,
    // One that cannot start shows a box with its error and waits.
    timeout: 20_000,
    // Light or dark as the app says; Playwright would make every page light.
    colorScheme: null,
    args: [...DRAWN, ...(process.env.COSMO_PACKAGED ? [] : [path.join(inject('build'), 'main/index.js')]), ...(first ? [path.join(home, first)] : []), ...args],
    env: environment(home, programs)
  })
  // Asked for now: the connection of one that ended by itself has no process any more.
  const program = app.process()
  let said = ''
  for (const stream of [program.stdout, program.stderr]) stream?.on('data', (data: Buffer) => (said += data.toString()))
  // The windows of tests beside each other take the front from one another; what a test sees must not hang on that.
  await app.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getFocusedWindow = () => BrowserWindow.getAllWindows()[0] ?? null
    app.emit('browser-window-blur')
  })
  // macOS and Windows know this folder themselves, whatever `HOME` says.
  if (process.env.COSMO_PACKAGED) {
    fs.mkdirSync(path.join(home, 'Downloads'), { recursive: true })
    await app.evaluate(({ app }, folder) => app.setPath('downloads', folder), path.join(home, 'Downloads'))
  }
  // Pages in windows of their own can be there before the main one.
  const main = (): Promise<Page> => vi.waitFor(() => {
    const window = app.windows().find((one) => one.url().includes('view=main'))
    if (!window) throw new Error('no main window')
    return window
  }, { timeout: 10_000, interval: 20 })
  const page = await app.firstWindow().then(main).catch(async (error: unknown) => {
    // Nothing is left running, and what the app wrote says why there is none.
    const windows = await Promise.race([app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => `${window.isVisible() ? 'shown' : 'hidden'} ${window.webContents.getURL()}`)), new Promise((done) => setTimeout(done, 2000, 'no answer'))]).catch(String)
    const log = ['config/logs/cosmo.log', 'config/cosmo.log', 'data/cosmo.log'].map((file) => path.join(home, file)).find((file) => fs.existsSync(file))
    program.kill('SIGKILL')
    const words = [`windows: ${JSON.stringify(windows)}`, `exit: ${program.exitCode}`, said, log ? fs.readFileSync(log, 'utf8') : 'no log'].join('\n')
    if (!left) fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    throw new Error(`the app opened no window\n${words}`, { cause: error })
  })
  page.setDefaultTimeout(5000)
  // Nothing pops up on the desktop of whoever runs the tests, nor is one needed; what was told is in `cosmoNotices`.
  await app.evaluate(({ Notification }) => {
    const told: string[] = []
    Object.assign(globalThis, { cosmoNotices: told })
    Notification.isSupported = () => true
    Notification.prototype.show = function () { told.push(this.title) }
  })
  await app.evaluate(({ clipboard, BrowserWindow }) => {
    const keep = (text: string): Promise<unknown> => Promise.all(BrowserWindow.getAllWindows().map((window) => window.webContents.executeJavaScript(`window.copied = ${JSON.stringify(text)}`)))
    Object.assign(clipboard, { writeText: keep })
  })
  await page.addInitScript(ownClipboard)
  await page.evaluate(ownClipboard)
  const errors: string[] = []
  page.on('console', (message) => void (message.type() === 'error' && errors.push(message.text())))
  page.on('pageerror', (error) => void errors.push(error.message))
  // Pages in windows of their own can be there too.
  const resize = ([width, height]: [number, number]): Promise<void> => app.evaluate(({ BrowserWindow }, [width, height]) =>
    BrowserWindow.getAllWindows().find(({ webContents }) => webContents.getURL().includes('view=main'))!.setContentSize(width, height), [width, height] as const)
  await resize(size)
  await page.waitForSelector('#root > *')
  const shot = async (name: string): Promise<void> => {
    if (process.env.COSMO_SHOTS) await page.screenshot({ path: path.join(process.env.COSMO_SHOTS, `${name}.png`) })
  }
  const gone = new Promise<void>((done) => (program.exitCode === null && program.signalCode === null ? program.once('exit', () => done()) : done()))
  /** As a user would, in the app's own turn: `app.close` breaks into whatever it does, and in the middle of a window's work that is a crash. */
  const quit = async (): Promise<void> => {
    // One that hangs, or still asks something, must not stay behind.
    const late = setTimeout(() => program.kill('SIGKILL'), 15_000)
    void app.evaluate(({ app }) => void setImmediate(() => app.quit())).catch(() => {})
    await gone
    clearTimeout(late)
    // `close` also waits for whoever else has the app's output open, as its background core does.
    await Promise.race([app.close(), new Promise((done) => setTimeout(done, 1000))])
  }
  return {
    app, page, home, errors, shot, quit,
    copied: () => page.evaluate(() => (window as unknown as { copied: string }).copied),
    async shotOther(name) {
      if (!process.env.COSMO_SHOTS) return
      const look = async (theme: string, locale: string, [width, height]: [number, number]): Promise<void> => {
        await page.evaluate((change) => window.cosmo.call('settings.set', [change]), { theme, locale })
        await resize([width, height])
        await page.waitForFunction((locale) => document.documentElement.lang === locale, locale)
        await page.waitForTimeout(250)
      }
      await look('light', 'tr', [1000, 680])
      await shot(`${name}-other`)
      await look((config.theme as string | undefined) ?? 'dark', (config.locale as string | undefined) ?? 'en', size)
    },
    async [Symbol.asyncDispose]() {
      // What was on screen when the test ended: of one that failed, why.
      await shot(`last-${(expect.getState().currentTestName ?? 'test').replace(/[^\w]+/g, '-').slice(0, 60)}`).catch(() => {})
      await quit()
      removeHome(home)
      // The system shows a window of its own for each of these.
      if (program.signalCode && program.signalCode !== 'SIGKILL') throw new Error(`the app crashed at its end: ${program.signalCode}`)
      const textless = errors.filter((error) => error.startsWith('no text for '))
      if (textless.length) throw new Error(textless.join('\n'))
    }
  }
}

/**
 * The app takes itself for the one the user works in, and goes on so: what it reads only then is read. The real focus is with whoever
 * uses the computer while the tests run; the system does not give it away, and it is not ours to take.
 */
export const toFront = ({ app }: TestApp): Promise<void> => app.evaluate(({ app }) => {
  app.removeAllListeners('browser-window-blur')
  app.emit('browser-window-focus')
})

/** The app's main modifier, as Playwright writes it. */
export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
/** Keys of the app while a terminal has the keyboard: elsewhere than on macOS Ctrl with a letter alone goes to the program in it. */
export const IN_TERMINAL = process.platform === 'darwin'
  ? { newTab: 'Meta+t', split: 'Meta+d', find: 'Meta+f', palette: 'Meta+k' }
  : { newTab: 'Control+Shift+`', split: 'Control+Shift+O', find: 'Control+Shift+F', palette: 'Control+Shift+P' }
