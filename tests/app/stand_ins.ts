/** Stand-ins for agents that only answer what Cosmo asks them outside a session: who is signed in and which models there are. For `launch({ programs })`. */

const home = `const home = (name, usual) => process.env[name] || path.join(process.env.COSMO_HOME_DIR, usual)`

/** Signs in with a code: writes its login after a moment. */
export const CODEX = `${home}
const folder = home('CODEX_HOME', '.codex')
const login = path.join(folder, 'auth.json')
const said = args.join(' ')
if (said === 'login status') {
  console.log(fs.existsSync(login) ? 'Logged in using ChatGPT' : 'Not logged in')
  process.exit(fs.existsSync(login) ? 0 : 1)
} else if (args[0] === 'logout') { fs.rmSync(login, { force: true }); console.log('Successfully logged out') }
else if (args[0] === 'login') {
  console.log('Welcome to Codex\\n\\n1. Open this link and sign in\\n   https://auth.example.com/codex/device\\n\\n2. Enter this one-time code\\n   WXYZ-12345\\n')
  const done = () => { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(login, '{}'); console.log('Successfully logged in'); process.exit(0) }
  const go = path.join(process.env.COSMO_HOME_DIR, 'signed-in-in-the-browser')
  setInterval(() => fs.existsSync(go) && done(), 50)
} else if (args.includes('app-server')) {
  const levels = (...names) => names.map((reasoningEffort) => ({ reasoningEffort, description: '' }))
  const data = [
    { model: 'gpt-6-astra', displayName: 'GPT-6 Astra', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: levels('low', 'medium', 'high', 'xhigh', 'very-deep') },
    { model: 'gpt-6-astra-mini', displayName: 'GPT-6 Astra Mini', supportedReasoningEfforts: levels('low', 'medium') }
  ]
  require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line)
    if (id !== undefined) console.log(JSON.stringify({ id, result: method === 'model/list' ? { data } : {} }))
  })
}`

export const CLAUDE = `
if (args[0] === 'auth' && args[1] === 'status') console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'ada@example.com', subscriptionType: 'max' }))
else if (args.includes('--settings')) {
  const all = ['low', 'medium', 'high', 'xhigh', 'max']
  const models = [
    { value: 'opus', displayName: 'Opus 5.6', resolvedModel: 'claude-opus-5-6', supportsEffort: true, supportedEffortLevels: all },
    { value: 'sonnet', displayName: 'Sonnet 5.6', resolvedModel: 'claude-sonnet-5-6', supportsEffort: true, supportedEffortLevels: all.slice(0, 3) },
    { value: 'haiku', displayName: 'Haiku 5.5', resolvedModel: 'claude-haiku-5-5' }
  ]
  fs.readFileSync(0)
  console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models } } }))
}`

/** Lists as many models as wanted, as one with every vendor behind it does. */
export const opencode = (models: number): string => `
if (args[0] === '--version') console.log('1.4.0')
if (args[0] === 'auth') console.log('0 credentials')
if (args[0] === 'models') console.log(Array.from({ length: ${models} }, (_, i) => ['anthropic/claude-sonnet', 'openai/gpt', 'google/gemini', 'qwen/coder'][i % 4] + '-' + (i + 1)).join('\\n'))`

export const CURSOR = `
if (args[0] === 'status') console.log('Logged in as ada@example.com')
if (args.includes('--list-models')) console.log('Available models\\n\\nauto - Auto (current)\\ncomposer-2 - Composer 2')`
