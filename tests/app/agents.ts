/**
 * A stand-in for Claude Code, for `launch({ programs: { claude: claude(`…`) } })`: a small script that does what a test needs, in a real
 * terminal of the app. It has
 * `say(text)`, `used(name, input, output)`: lines of its transcript, as Claude writes them;
 * `await permission(command)`: asks for a command as Claude's hook does; whether it was allowed;
 * `cosmo(args)`: the `cosmo` command, as an agent calls it; `ran(args)`: the same, for its `code`, `out` and `err`;
 * `starts(name, args, options)`: another program of `programs`, as `spawn` does;
 * `endTurn()`: the turn is over; `heard(async text => …)`: every message typed into its terminal, the first one too; for a task the whole brief.
 * With `heard(…, text => true)` a message is lost on the way: the agent shows nothing of it.
 */
export const claude = (script: string): string => `
const { spawn } = require('child_process'), { randomUUID } = require('crypto')
const after = (name) => args[args.indexOf(name) + 1]
if (args.includes('--version')) { console.log('2.9.0 (Claude Code)'); process.exit() }
const session = args.includes('--resume') ? after('--resume') : args.includes('--session-id') ? after('--session-id') : randomUUID()
const file = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.COSMO_HOME_DIR, '.claude'), 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), session + '.jsonl')
fs.mkdirSync(path.dirname(file), { recursive: true })
let parentUuid = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\\n').at(-1)).uuid : null
const record = (type, content, more = {}) => fs.appendFileSync(file, JSON.stringify({ type, parentUuid, uuid: (parentUuid = randomUUID()), sessionId: session, timestamp: new Date().toISOString(), cwd: process.cwd(), message: { role: type, content, ...more } }) + '\\n')
// On Windows what the script says that Git Bash runs: Node starts no script there but through cmd.exe, which changes the words.
const cosmoCommand = () => {
  if (process.platform !== 'win32') return ['cosmo']
  const file = process.env.PATH.split(';').map((dir) => path.join(dir, 'cosmo')).find((one) => fs.existsSync(one))
  return /exec '(.+)' '(.+)' /.exec(fs.readFileSync(file, 'utf8')).slice(1)
}
const ran = (argv, input = '') => new Promise((done) => {
  const [program, ...first] = cosmoCommand()
  const child = spawn(program, [...first, ...argv], { env: { ...process.env, ...(process.platform === 'win32' && { ELECTRON_RUN_AS_NODE: '1' }) } })
  let out = '', err = ''
  child.stdout.on('data', (data) => (out += data))
  child.stderr.on('data', (data) => (err += data))
  child.on('close', (code) => done({ code, out, err }))
  child.stdin.end(input)
})
const run = async (argv, input) => {
  const { out, err } = await ran(argv, input)
  process.stderr.write(err)
  return out
}
const hook = (event) => run(['hook', 'claude'], JSON.stringify({ session_id: session, transcript_path: file, cwd: process.cwd(), ...event }))
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const cosmo = (argv) => run(argv)
const starts = (name, argv = [], options = {}) => process.platform === 'win32'
  ? spawn('node', [path.join(process.env.COSMO_HOME_DIR, 'bin', name + '.cjs'), ...argv], options)
  : spawn(name, argv, options)
const say = (text) => record('assistant', [{ type: 'text', text }], { model: 'claude-opus-5-6', usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 24000, cache_creation_input_tokens: 0 } })
const used = (name, input, output) => {
  const id = 'toolu_' + randomUUID()
  record('assistant', [{ type: 'tool_use', id, name, input }])
  record('user', [{ type: 'tool_result', tool_use_id: id, content: output }])
}
const permission = async (command) => (await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } })).includes('"allow"')
const endTurn = () => hook({ hook_event_name: 'Stop' })
const heard = async (act, isLost = () => false) => {
  // Asked whether it is signed in, it does not say, unless the script did: the word after that is no task.
  if (args[0] === 'auth') process.exit(1)
  await hook({ hook_event_name: 'SessionStart', source: 'startup' })
  const turn = async (text) => {
    record('user', text)
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: text })
    const brief = /^Read the (?:Cosmo task brief|message from the user) at (.+) and follow it/.exec(text)
    await act(brief ? fs.readFileSync(brief[1], 'utf8') : text)
  }
  process.stdin.setRawMode?.(true)
  process.stdout.write('\\x1b[?2004h> ')
  let typed = ''
  let last = Promise.resolve()
  process.stdin.on('data', (data) => {
    // Escape stops a turn; it is no part of what is typed.
    if (String(data) === '\\x1b') return
    typed += data
    const end = typed.lastIndexOf('\\r')
    if (end < 0) return
    const text = typed.slice(0, end).replace(/\\x1b\\[20[01]~/g, '').trim()
    typed = typed.slice(end + 1)
    if (text && !isLost(text)) last = last.then(() => turn(text))
  })
  const first = args.at(-1)
  if (args.length > 1 && !first.startsWith('-') && !/^--./.test(args.at(-2))) last = turn(first)
}

;(async () => {
${script}
})()`
