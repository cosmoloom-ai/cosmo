// After packaging: does the program in `dist/` start, and does the native code in it load? It says its version, runs a program in a
// real terminal and loads speech to text, all without a window. What is missing in a package shows here, and not at a user's.
import { execFileSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const PROGRAM = { darwin: 'mac*/Cosmo.app/Contents/MacOS/Cosmo', linux: 'linux*-unpacked/cosmo-desktop', win32: 'win*-unpacked/Cosmo.exe' }
const RESOURCES = process.platform === 'darwin' ? '../../Resources' : '../resources'

const [program, ...others] = globSync(join('dist', PROGRAM[process.platform]))
if (!program || others.length) throw new Error(`one packaged program in dist/ is needed: ${[program, ...others].join(', ') || 'there is none'}`)
const app = resolve(program, RESOURCES, 'app.asar')
const run = (...args) => execFileSync(resolve(program), args, { encoding: 'utf8', timeout: 120_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })

/** Runs in the packaged program. */
function native(modules, speech) {
  const load = process.getBuiltinModule('node:module').createRequire(modules)
  load(speech)
  const [shell, args] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'echo from a terminal']] : ['/bin/sh', ['-c', 'echo from a terminal']]
  const terminal = load('node-pty').spawn(shell, args, { useConptyDll: true })
  let said = ''
  terminal.onData((data) => (said += data))
  terminal.onExit(() => {
    console.log(said)
    process.exit()
  })
}

function check(what, said, wanted) {
  if (!said.includes(wanted)) throw new Error(`${what}: ${JSON.stringify(wanted)} is not in ${JSON.stringify(said)}`)
  console.log(`${what}: fine`)
}

if (!existsSync(join(resolve(program, RESOURCES), 'licenses'))) throw new Error('the licences are not in the package')
check('its command line', run(join(app, 'out/main/cli.js'), 'version'), JSON.parse(readFileSync('package.json', 'utf8')).version)
check('its native code', run('-e', `(${native})(${JSON.stringify(join(app, 'package.json'))}, '@fugood/node-whisper-${process.platform}-${process.arch}')`), 'from a terminal')
