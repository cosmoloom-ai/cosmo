/**
 * A stand-in for Claude Code, for `launch({ programs: { claude: claude(`…`) } })`: a small script that does what a test needs, in a real
 * terminal of the app. It has
 * `say(text)`, `used(name, input, output)`: lines of its transcript, as Claude writes them;
 * `await permission(command)`: asks for a command as Claude's hook does; whether it was allowed;
 * `cosmo(args)`: the `cosmo` command, as an agent calls it;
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
const run = (argv, input = '') => new Promise((done) => {
  const child = spawn('cosmo', argv, { stdio: ['pipe', 'pipe', 'inherit'], shell: process.platform === 'win32' })
  let out = ''
  child.stdout.on('data', (data) => (out += data))
  child.on('close', () => done(out))
  child.stdin.end(input)
})
const hook = (event) => run(['hook', 'claude'], JSON.stringify({ session_id: session, transcript_path: file, cwd: process.cwd(), ...event }))
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const cosmo = (argv) => run(argv)
const say = (text) => record('assistant', [{ type: 'text', text }], { model: 'claude-opus-5-6', usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 24000, cache_creation_input_tokens: 0 } })
const used = (name, input, output) => {
  const id = 'toolu_' + randomUUID()
  record('assistant', [{ type: 'tool_use', id, name, input }])
  record('user', [{ type: 'tool_result', tool_use_id: id, content: output }])
}
const permission = async (command) => (await hook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } })).includes('"allow"')
const endTurn = () => hook({ hook_event_name: 'Stop' })
const heard = async (act, isLost = () => false) => {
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
