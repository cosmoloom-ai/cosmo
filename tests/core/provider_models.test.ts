import { bin, home, program, read, root, write } from './util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ProviderSettings } from '../../src/core/config'
import { AgentKind, Effort, models } from '../../src/core/providers'
import { antigravityLaunch, familyRows } from '../../src/core/providers/antigravity_models'
import { launch } from '../../src/core/providers/launch'
import { claudeName, labelFromId } from '../../src/core/providers/model_names'
import { opencodeApi, parseReply } from '../../src/core/providers/model_replies'
import { acpSession, asConfigured, codexModels, codexPage } from '../../src/core/providers/model_rpc'

const { ModelEntry, ListedModels } = models
type Entry = models.ModelEntry
const settings = (kind: AgentKind, more: Partial<ProviderSettings> = {}): ProviderSettings => ({ ...ProviderSettings.default(kind), ...more })
const listing = (found: Entry[], at = 1): models.ListedModels => ({ at, models: found, with_levels: true })
const ids = (found: Entry[]): string[] => found.map((model) => model.id)
const pairs = (found: Entry[]): [string, string][] => found.map((model) => [model.id, model.label])
const until = (done: () => boolean) => vi.waitFor(() => expect(done()).toBe(true), { timeout: 10_000, interval: 10 })

const AGY = `Fetching available models...
gemini-4-neon-high\tGemini 4 Neon (High)
gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)
gemini-4-neon-medium\tGemini 4 Neon (Medium)
gemini-4-neon-low\tGemini 4 Neon (Low)
gemini-4-carbon-medium\tGemini 4 Carbon (Medium)
gemini-4-carbon-high\tGemini 4 Carbon (High)
gemini-pro-orchestrator-neon\tOrchestrator (Neon)
gemini-pro-orchestrator\tOrchestrator (Carbon)
claude-opus-5-5-low\tClaude Opus 5.5 (Low)
claude-opus-5-5-high\tClaude Opus 5.5 (High)
`

it.each([
  ['claude-opus-5-5', 'Claude Opus 5.5'],
  ['gpt-5.4-mini', 'GPT 5.4 Mini'],
  ['grok-4-1-fast', 'Grok 4.1 Fast'],
  ['opencode/big-pickle', 'Opencode Big Pickle'],
  ['gemini-2.5-pro-preview-05-20', 'Gemini 2.5 Pro Preview 05 20'],
  ['opus[1m]', 'Opus (1M context)'],
  ['sonnet[x]', 'Sonnet[x]']
])('names %s %s', (id, label) => {
  expect(labelFromId(id)).toBe(label)
})

/** Cut from what each CLI really printed. */
describe('what the CLIs print', () => {
  it.each<[Parameters<typeof parseReply>[0], string, [string, string][]]>([
    ['id_per_line', 'opencode/big-pickle\nopencode/gpt-5.4-mini\n\nsome notice here\nopencode/big-pickle\n', [['opencode/big-pickle', 'Opencode Big Pickle'], ['opencode/gpt-5.4-mini', 'Opencode GPT 5.4 Mini']]],
    ['tab_separated', 'Gemini 3 Pro (High)\nLoading\n', [['Gemini 3 Pro (High)', 'Gemini 3 Pro (High)']]],
    ['dash_labelled', 'Available models\n\nauto - Auto (current, default)\ngpt-5.4 - GPT-5.4\nsonnet-5\nLoading...\n', [['auto', 'Auto'], ['gpt-5.4', 'GPT-5.4'], ['sonnet-5', 'sonnet-5']]],
    ['table', 'provider  model         context  max-out  thinking  images\nanthropic claude-opus-5-5 200K 64K yes yes\n', [['anthropic/claude-opus-5-5', 'Anthropic Claude Opus 5.5']]],
    ['omp_json', 'Update available\n{"models":[{"provider":"anthropic","id":"claude-opus-5-5","name":"Claude Opus 5.5"},{"selector":"openai/gpt-5.5"}]}', [['anthropic/claude-opus-5-5', 'Claude Opus 5.5'], ['openai/gpt-5.5', 'Openai GPT 5.5']]],
    ['kiro_json', '{"models":[{"model_id":"auto"},{"model_id":"claude-sonnet-5"}],"default_model":"auto"}', [['auto', 'Auto'], ['claude-sonnet-5', 'Claude Sonnet 5']]],
    ['name_then_id', 'MODEL\n-----\n\u001b[1mQwen3 Coder Plus\u001b[0m (qwen/qwen3-coder-plus)\nbare-model\nWarning: sign in.\nVery Long Name (provider/abcdefgh…)\n', [['qwen/qwen3-coder-plus', 'Qwen3 Coder Plus'], ['bare-model', 'bare-model']]],
    ['id_then_json', 'kilo/gpt-5.5\n{\n  "name": "GPT 5.5",\n  "variants": {}\n}\nmimo/flash — window 1M, compacts at 900K\n{}\n', [['kilo/gpt-5.5', 'kilo/GPT 5.5'], ['mimo/flash', 'mimo/flash']]],
    ['copilot_help', '  `mergeStrategy`: x\n    - "rebase"\n\n  `model`: AI model to use.\n    - "claude-sonnet-5.5"\n    - "gpt-6-sol"\n\n  `contextTier`: tier\n    - "default"\n', [['claude-sonnet-5.5', 'Claude Sonnet 5.5'], ['gpt-6-sol', 'GPT 6 Sol']]],
    ['supported_in_help', '  --model <model>    Model for the current session. Currently supported: (default-model, hy3,\n     gpt-5.5)\n  --effort <level>  Level (minimal, low)\n', [['default-model', 'Default Model'], ['hy3', 'Hy3'], ['gpt-5.5', 'GPT 5.5']]],
    ['id_and_note', 'Available models  ·  115 models\n\nOpen Source\n\nz-ai/glm-5.3-flash                      fast, affordable GLM coding\nclaude-opus-5-6   most capable\n', [['z-ai/glm-5.3-flash', 'Glm 5.3 Flash'], ['claude-opus-5-6', 'Claude Opus 5.6']]],
    ['reasonix_json', '{"providers":[{"name":"deepseek","models":["deepseek-flash","deepseek-v4-pro"]}]}', [['deepseek-flash', 'Deepseek Flash'], ['deepseek-v4-pro', 'Deepseek V4 Pro']]]
  ])('%s', (reply, out, wanted) => {
    expect(pairs(parseReply(reply, out))).toEqual(wanted)
    expect(parseReply(reply, out.replaceAll('\n', '\r\n'))).toEqual(parseReply(reply, out))
  })

  it('may be a notice, which is not a model', () => {
    const notice = 'No models available. Use /login to log into a provider via OAuth or API key. See:\n'
    for (const reply of ['id_per_line', 'tab_separated', 'dash_labelled', 'table', 'omp_json', 'name_then_id', 'id_and_note', 'claude_control', 'copilot_help'] as const) {
      expect(parseReply(reply, notice), reply).toEqual([])
    }
  })

  it('may name the levels a model takes, or that it takes none', () => {
    const kimi = parseReply('kimi_json', '{"providers":{},"models":{"kimi-code/k3":{"display_name":"K3","support_efforts":["low","high","max"],"default_effort":"max"}}}')
    expect(kimi).toEqual([{ id: 'kimi-code/k3', label: 'K3', efforts: ['low', 'high', 'max'], default_effort: 'max', no_effort: false, is_default: false }])
    const omp = parseReply('omp_json', '{"models":[{"selector":"apple/on-device","name":"AFM","thinking":null},{"selector":"ollama/qwen3","name":"Qwen3","thinking":["low","max"]}]}')
    expect(omp.map((model) => [model.efforts, model.no_effort])).toEqual([[[], true], [['low', 'max'], false]])
    expect(parseReply('table', 'ollama tiny 8K 4K no no\na b 8K 4K yes no\n').map((model) => model.no_effort)).toEqual([true, false])
    const ante = parseReply('ante_json', '{"providers":[{"id":"openrouter","display_name":"OpenRouter","preferred_models":[{"id":"openai/gpt-6.3-astra","effort":"medium","supported_efforts":["low","medium"]}]}]}')
    expect(ante).toMatchObject([{ id: 'openrouter/openai/gpt-6.3-astra', efforts: ['low', 'medium'], default_effort: 'medium' }])
  })
})

describe('Claude', () => {
  const answer = (rows: object[]) => `{"type":"system","subtype":"init"}\n${JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models: rows } } })}\n`

  it('lists what each row runs, then the aliases', () => {
    const out = answer([
      { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-sonnet-5-5' },
      { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' },
      { value: 'claude-fable-5-2', displayName: 'Claude Fable 5.2' },
      { value: 'cc-update-required-1', displayName: 'Update', disabled: true },
      { value: 'claude-3-5-sonnet-20241022', displayName: 'Claude 3.5 Sonnet' }
    ])
    expect(pairs(parseReply('claude_control', out))).toEqual([
      ['claude-opus-5-5', 'Opus 5.5'], ['claude-fable-5-2', 'Fable 5.2'], ['claude-3-5-sonnet-20241022', 'Claude 3.5 Sonnet'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['opus', 'Opus']
    ])
    expect(parseReply('claude_control', '{"type":"control_response","response":{"subtype":"error"}}')).toEqual([])
    expect(claudeName('claude-opus-5-5-20261001')).toBe('Opus 5.5')
  })

  it('is asked with a control request, the user’s hooks off', async () => {
    const command = program('claude-lists', `const settings = JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8'))
      const request = JSON.parse(fs.readFileSync(0, 'utf8'))
      if (settings.disableAllHooks && args.includes('--strict-mcp-config') && request.request.subtype === 'list_models') process.stdout.write(${JSON.stringify(answer([{ value: 'opus', displayName: 'Opus' }]))})`)
    expect(ids((await models.list(settings('claude_agent_teams', { command }))).models)).toEqual(['opus'])
  })

  it('starts on the model it recommends, or on the one the user set in it', async () => {
    const rows = [{ value: 'default', resolvedModel: 'claude-opus-5-6' }, { value: 'opus', displayName: 'Opus 5.6', resolvedModel: 'claude-opus-5-6' }, { value: 'haiku', displayName: 'Haiku 5.5' }]
    const command = program('claude-starts', `fs.readFileSync(0); process.stdout.write(${JSON.stringify(answer(rows))})`)
    const starts = async () => models.defaultModel(settings('claude_agent_teams', { command, listed: await models.list(settings('claude_agent_teams', { command })) }))?.id
    expect(await starts()).toBe('claude-opus-5-6')
    write(path.join(home, '.claude/settings.json'), '{"model":"haiku[1m]"}')
    expect(await starts()).toBe('haiku')
    write(path.join(home, '.claude/settings.json'), '{"model":"claude-of-tomorrow"}')
    expect(await starts()).toBeUndefined()
    fs.rmSync(path.join(home, '.claude/settings.json'))
  })

  it('offers only the levels of the model', () => {
    const levels = ['low', 'medium', 'high', 'max']
    const s = settings('claude_code', {
      listed: listing(parseReply('claude_control', answer([
        { value: 'opus', displayName: 'Opus 5.6', resolvedModel: 'claude-opus-5-6', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { value: 'claude-opus-4-6', displayName: 'Opus 4.6', supportsEffort: true, supportedEffortLevels: levels },
        { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5' }
      ])))
    })
    expect(models.effortChoices(s, 'claude-opus-5-6')).toEqual(['default', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(models.effortChoices(s, 'claude-opus-4-6')).toEqual(['default', ...levels])
    expect(models.effortChoices(s, 'claude-haiku-4-5'), 'takes no level').toEqual([])
  })
})

describe('Codex', () => {
  const effort = (...levels: string[]) => levels.map((reasoningEffort) => ({ reasoningEffort, description: '' }))
  const page = codexPage({
    data: [
      { model: 'gpt-6-astra', displayName: 'GPT-6 Astra', defaultReasoningEffort: 'low', supportedReasoningEfforts: effort('low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent') },
      { id: 'gpt-small', defaultReasoningEffort: 'medium', supportedReasoningEfforts: effort('low', 'medium', 'high') },
      { model: 'odd', defaultReasoningEffort: 'max', supportedReasoningEfforts: [] },
      { model: 'secret', hidden: true }
    ],
    nextCursor: 'abc'
  })
  const codex = settings('codex', { listed: listing(page.models) })

  it('lists its models a page at a time, with their levels', () => {
    expect([pairs(page.models), page.next]).toEqual([[['gpt-6-astra', 'GPT-6 Astra'], ['gpt-small', 'gpt-small'], ['odd', 'odd']], 'abc'])
    expect(page.models.map((model) => model.default_effort), 'one the model does not list is none').toEqual(['low', 'medium', null])
    expect(models.effortKeyOrder(page.models[0]!.efforts), 'as Codex’s keys walk them').toEqual(['low', 'medium', 'high', 'xhigh', 'persistent', 'max', 'ultra'])
  })

  it('offers what a model takes, and shows what the run gets', () => {
    expect(models.effortChoices(codex, 'gpt-6-astra'), 'in its own order').toEqual(['default', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'])
    const every = ['default', 'low', 'medium', 'high']
    for (const model of ['gpt-small', 'default', 'odd']) expect(models.effortChoices(codex, model), model).toEqual(every)
    expect((['gpt-6-astra', 'gpt-small', 'default'] as const).map((model) => models.effortOn(codex, model, 'max'))).toEqual(['max', 'default', 'high'])
  })

  it('says which model it starts on: without a choice that one’s levels are offered', async () => {
    const { models: found } = codexPage({ data: [
      { model: 'small', supportedReasoningEfforts: effort('low') },
      { model: 'astra', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: effort('low', 'ultra', 'persistent') }
    ] })
    const s = settings('codex', { listed: ListedModels.from(JSON.parse(JSON.stringify(ListedModels.toJson(listing(found))))) })
    expect(models.defaultModel(s)?.id).toBe('astra')
    expect([models.effortChoices(s, 'default'), models.defaultEffort(s, 'default')]).toEqual([['default', 'low', 'ultra', 'persistent'], 'low'])
    expect((await launch('codex', s, 'default', 'ultra', 'cli', 'hi')).args.join(' ')).toContain('model_reasoning_effort=ultra')
  })

  it('follows the model and the level in the user’s own config', () => {
    const both = [{ ...ModelEntry.new_('astra'), efforts: ['low', 'high'], default_effort: 'low', is_default: true }, { ...ModelEntry.new_('small'), efforts: ['low'], default_effort: 'low' }]
    const read = (config: object) => asConfigured(both, config).map((model) => [model.id, model.is_default, model.default_effort])
    expect(read({})).toEqual([['astra', true, 'low'], ['small', false, 'low']])
    expect(read({ model: 'small', model_reasoning_effort: 'high' })).toEqual([['astra', false, 'high'], ['small', true, 'low']])
    expect(read({ model: 'one it does not list' }), 'rather no name than a wrong one').toEqual([['astra', false, 'low'], ['small', false, 'low']])
  })

  it('may have a level nobody heard of yet: it is offered and passed on by its own name', async () => {
    const { models: found } = codexPage({ data: [{ model: 'next', supportedReasoningEfforts: effort('low', 'Very-Deep', '--evil', 'two words') }] })
    const s = settings('codex', { listed: listing(found) })
    expect(models.effortChoices(s, 'next')).toEqual(['default', 'low', 'very-deep'])
    expect((await launch('codex', s, 'next', 'very-deep', 'cli', 'hi')).args.join(' ')).toContain('model_reasoning_effort=Very-Deep')
    expect(models.effortOn(settings('codex', { listed: listing(page.models) }), 'gpt-small', 'very-deep'), 'another model has no such level').toBe('default')
  })
})

describe('Antigravity', () => {
  const listed = parseReply('tab_separated', AGY)

  it('shows one row for a family', () => {
    expect(listed.length).toBe(10)
    expect(pairs(familyRows(listed))).toEqual([
      ['gemini-4-neon', 'Gemini 4 Neon'], ['gemini-4-carbon', 'Gemini 4 Carbon'], ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'], ['gemini-pro-orchestrator', 'Orchestrator (Carbon)'], ['claude-opus-5-5', 'Claude Opus 5.5']
    ])
    expect(models.effortChoices(settings('antigravity', { listed: listing(listed) }), 'gemini-4-carbon')).toEqual(['default', 'medium', 'high'])
  })

  it.each<[string, Effort, string | null, string | null]>([
    ['gemini-4-neon', 'medium', 'gemini-4-neon-medium', 'medium'],
    ['gemini-4-neon', 'max', 'gemini-4-neon-xhigh', 'xhigh'],
    ['gemini-4-carbon', 'max', 'gemini-4-carbon-high', 'high'],
    ['gemini-4-neon', 'default', 'gemini-4-neon-high', null],
    ['gemini-4-carbon', 'low', 'gemini-4-carbon', 'low'],
    ['gemini-4-neon-high', 'low', 'gemini-4-neon', 'low'],
    ['gemini-4-neon-high', 'high', 'gemini-4-neon-high', 'high'],
    ['gemini-4-neon-high', 'default', 'gemini-4-neon-high', null],
    ['gemini-4-neon-low', 'max', 'gemini-4-neon', 'xhigh'],
    ['gemini-pro-orchestrator', 'max', 'gemini-pro-orchestrator', 'max'],
    ['', 'high', null, 'high']
  ])('runs %s at %s as %s %s', (model, effort, runs, level) => {
    expect(antigravityLaunch(listed, model || null, effort)).toEqual({ model: runs, level })
  })

  it('shows the level the run gets', () => {
    const s = settings('antigravity', { listed: listing(listed) })
    for (const effort of ['max', 'ultra', 'xhigh'] as const) expect(models.effortOn(s, 'gemini-4-carbon', effort), effort).toBe('high')
  })
})

describe('OpenCode 2', () => {
  const api = JSON.stringify({
    location: { directory: '/home/me' },
    data: [
      { id: 'deepseek-flash', providerID: 'opencode', name: 'DeepSeek Flash', variants: [{ id: 'low', settings: {} }, { id: 'high' }, { id: 'max' }] },
      { id: 'big-pickle', providerID: 'opencode', name: 'Big Pickle', variants: [] },
      { id: 'qwen3:1.7b', providerID: 'ollama' },
      { id: 'bad model', providerID: 'opencode' }, { id: 'x#y', providerID: 'opencode' }, { providerID: 'opencode' }
    ]
  })

  it('names each model’s variants', () => {
    expect(opencodeApi(api).map((model) => [model.id, model.label, model.efforts])).toEqual([
      ['opencode/deepseek-flash', 'opencode/DeepSeek Flash', ['low', 'high', 'max']], ['opencode/big-pickle', 'opencode/Big Pickle', []], ['ollama/qwen3:1.7b', labelFromId('ollama/qwen3:1.7b'), []]
    ])
    expect(opencodeApi('not json')).toEqual([])
  })

  it('is asked again when its server has only just started', async () => {
    const calls = path.join(bin, 'oc2-calls')
    const command = program('oc2', `fs.appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n')
      const asked = fs.readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n')
      if (args[0] === 'models') console.log('opencode/deepseek-flash')
      else console.log(asked.length > 1 ? ${JSON.stringify(api)} : '{"data":[]}')`)
    const found = await models.list(settings('opencode2', { command }))
    expect(found.models[0]!.efforts).toEqual(['low', 'high', 'max'])
    expect(read(calls).trim().split('\n')).toEqual(['api model.list', 'models', 'api model.list'])
  })

  it.each<[string[], Effort, string | null]>([
    [['none', 'minimal', 'low', 'max'], 'low', 'low'],
    [['none', 'minimal', 'low', 'max'], 'default', null],
    [['minimal', 'high', 'xhigh'], 'low', 'minimal'],
    [['minimal', 'high', 'xhigh'], 'medium', null],
    [['minimal', 'high', 'xhigh'], 'max', 'xhigh'],
    [['none', 'high'], 'low', null]
  ])('has %j for %s: %s', (levels, effort, variant) => {
    expect(models.variantFor(levels, effort)).toBe(variant)
  })
})

describe('an Agent Client Protocol session', () => {
  it('offers models, and levels for the one it starts on', () => {
    const found = acpSession({
      sessionId: 's',
      configOptions: [
        { id: 'model', category: 'model', currentValue: 'b', options: [{ group: 'g', name: 'G', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }] },
        { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'off', name: 'off' }, { value: 'low', name: 'low' }, { value: 'not a level', name: '?' }] }
      ]
    })
    expect(found.map((model) => [model.id, model.label, model.efforts, model.is_default])).toEqual([['a', 'A', [], false], ['b', 'B', ['off', 'low'], true]])
    expect(pairs(acpSession({ models: { currentModelId: 'x(openai)', availableModels: [{ modelId: 'x(openai)', name: 'X' }] } }))).toEqual([['x', 'X']])
    expect(acpSession({})).toEqual([])
  })

  it('is opened outside any project and closed again', async () => {
    const kind = AgentKind.all().find((k) => AgentKind.spec(k).list_models?.reply === 'acp')!
    const log = path.join(bin, 'acp-log')
    const command = program('acp', `require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const { id, method, params } = JSON.parse(line)
      fs.appendFileSync(${JSON.stringify(log)}, [method, params?.cwd ?? params?.sessionId].join(' ').trim() + '\\n')
      const results = { initialize: { agentCapabilities: { sessionCapabilities: { close: {} } } }, 'session/new': { sessionId: 's1', models: { availableModels: [{ modelId: 'm', name: 'M' }] } } }
      console.log(JSON.stringify({ jsonrpc: '2.0', method: 'notice' }))
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result: results[method] ?? {} }))
    })`)
    expect(pairs((await models.list(settings(kind, { command }))).models)).toEqual([['m', 'M']])
    const [hello, opened, closed, ...more] = read(log).trim().split('\n')
    expect([hello, closed, more]).toEqual(['initialize', 'session/close s1', []])
    const cwd = opened!.replace('session/new ', '')
    expect(cwd.startsWith(path.join(root, 'config')), 'not where other users can put files').toBe(true)
    expect(fs.readdirSync(cwd)).toEqual([])
  })
})

describe('Codex’s app server', () => {
  const ask = (command: string, limit = 20_000) => codexModels(command, [], root, [], limit)
  const alive = (pid: number): boolean => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }

  it('is asked page after page', async () => {
    const command = program('codex-rpc', `require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') console.log('not json\\n' + JSON.stringify({ id, result: {} }))
      if (method === 'config/read') console.log(JSON.stringify({ id, error: { message: 'unknown method' } }))
      if (method === 'model/list') console.log(JSON.stringify({ id, result: params.cursor ? { data: [{ model: 'b' }, { model: 'a' }] } : { data: [{ model: 'a' }], nextCursor: 'next' } }))
    })`)
    expect(ids(await ask(command)), 'also of one that has no config to tell').toEqual(['a', 'b'])
  })

  it('that fails says why', async () => {
    const refuses = program('codex-refuses', "process.stdin.once('data', () => console.log(JSON.stringify({ id: 1, error: { message: 'not signed in' } })))")
    await expect(ask(refuses)).rejects.toThrow('initialize: not signed in')
    await expect(ask(program('codex-ends', ''))).rejects.toThrow('no answer to initialize')
    await expect(ask(path.join(bin, 'not-there'))).rejects.toThrow(/could not start/)
  })

  it('that prints without end is stopped', async () => {
    const command = program('codex-floods', "const text = 'x'.repeat(1 << 20); const more = () => process.stdout.write(text, more); more(); setTimeout(() => process.exit(), 20000)")
    await expect(ask(command)).rejects.toThrow('its answer is too long')
  })

  it('that hangs is given up, and nothing of it is left running', async () => {
    const pids = path.join(bin, 'hang-pids')
    const command = program('codex-hangs', `const child = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' })
      fs.writeFileSync(${JSON.stringify(`${pids}.new`)}, process.pid + ' ' + child.pid); fs.renameSync(${JSON.stringify(`${pids}.new`)}, ${JSON.stringify(pids)})
      setTimeout(() => {}, 20000)`)
    const asked = expect(ask(command, 1500)).rejects.toThrow('timed out')
    await until(() => fs.existsSync(pids))
    await asked
    const started = read(pids).split(' ').map(Number)
    await until(() => !started.some(alive))
  })
})

describe('asking', () => {
  it('has no list of its own: an agent that was not asked offers only what the user added', () => {
    for (const kind of AgentKind.all()) expect(models.modelChoices(settings(kind)), kind).toEqual([])
    const s = settings('claude_code', { extra_models: ['mine', 'default', 'mine', 'a'], listed: listing([ModelEntry.new_('a', 'A')]) })
    expect(pairs(models.modelChoices(s))).toEqual([['a', 'A'], ['mine', 'Mine']])
  })

  it('goes one CLI after the other, tells what is news, and outlives a failure', async () => {
    const running = path.join(bin, 'running')
    /** Fails when another one is still at work. */
    const alone = (name: string, out: string) => program(name, `fs.mkdirSync(${JSON.stringify(running)}); setTimeout(() => { fs.rmdirSync(${JSON.stringify(running)}); console.log(${JSON.stringify(out)}) }, 60)`)
    const cursor = settings('cursor', { command: alone('list-cursor', 'auto - Auto\n'), listed: listing([ModelEntry.new_('auto', 'Auto')], 5) })
    const kilo = settings('kilocode', { command: alone('list-kilo', 'kilo/gpt-6\n{}\n'), listed: listing([ModelEntry.new_('kilo/gpt-5')], 5) })
    const pi = settings('pi', { command: alone('list-pi', 'No models available. Use /login to log in.\n') })
    const agy = settings('antigravity', { command: alone('list-agy', 'a-low\tA (Low)\n') })
    const heard: [AgentKind, string[], boolean][] = []
    await models.listAll([cursor, pi, kilo, agy, settings('kimi', { command: path.join(bin, 'not-there') })], (kind, listed, news) => heard.push([kind, ids(listed.models), news]))
    expect(heard).toEqual([['cursor', ['auto'], false], ['kilocode', ['kilo/gpt-6'], true], ['antigravity', ['a-low'], true]])
  })

  it('is shared by callers at the same moment, with the user’s variables and outside any project', async () => {
    const log = path.join(bin, 'asked-cursor')
    const command = program('list-shared', `fs.appendFileSync(${JSON.stringify(log)}, process.cwd() + ' ' + process.env.MINE + '\\n'); console.log('auto - Auto')`)
    const s = settings('cursor', { command, env: new Map([['MINE', 'x']]) })
    const [one, two] = [models.list(s), models.list(s)]
    expect(models.running('cursor') && !models.due(s, 'forced')).toBe(true)
    expect(await one).toBe(await two)
    expect(read(log)).toBe(`${home} x\n`)
    expect([models.running('cursor'), models.due(s, 'picker'), models.due(s, 'launch'), models.due(s, 'forced')], 'a pause between tries, unless the user asks').toEqual([false, false, false, true])
    const old = { ...s, listed: listing([ModelEntry.new_('auto')]) }
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    expect([models.due(s, 'picker'), models.due(old, 'picker')], 'a minute while it listed none, else an hour').toEqual([true, false])
    later.mockRestore()
  })

  it('at a start leaves out agents that are off, and OpenCode once it has a listing', () => {
    const at = Math.floor(Date.now() / 1000)
    const fresh = listing([ModelEntry.new_('a/b', 'B')], at)
    // Kinds no other test asked: a listing just asked for is not due.
    expect(models.due(settings('claude_code', { listed: fresh }), 'launch'), 'however fresh the last answer is').toBe(true)
    expect(models.due(settings('claude_code', { listed: fresh }), 'picker')).toBe(false)
    expect(models.due(settings('claude_code', { disabled: true }), 'launch')).toBe(false)
    expect([models.due(settings('opencode'), 'launch'), models.due(settings('opencode', { listed: fresh }), 'launch')]).toEqual([true, false])
    expect(models.canList('aider'), 'it has no listing').toBe(false)
    process.env.COSMO_NO_MODEL_LISTING = '1'
    expect(models.due(settings('claude_code'), 'forced')).toBe(false)
    delete process.env.COSMO_NO_MODEL_LISTING
  })

  it('is due again after an hour, a costly one after a day, and once for a listing from before levels were kept', () => {
    const saved = ListedModels.from({ at: 1000, models: [{ id: 'gpt-6-astra', label: 'GPT-6 Astra' }] })
    expect(saved.models[0]!.efforts).toEqual([])
    expect(JSON.stringify(ListedModels.toJson(saved))).not.toContain('efforts')
    expect(models.listingStale(settings('codex', { listed: saved }), 1100)).toBe(true)
    expect(models.isNews(saved, { ...saved, with_levels: true }), 'saved, so that it is not asked for each time').toBe(true)
    expect(models.listingStale(settings('codex', { listed: { ...saved, with_levels: true } }), 1100)).toBe(false)
    expect(models.listingStale(settings('cursor', { listed: saved }), 1100), 'its levels do not differ by model').toBe(false)
    expect(models.listingStale(settings('cursor', { listed: saved }), 1000 + 3601), 'its CLI may have been updated').toBe(true)
    const costly = settings('opencode', { listed: { ...saved, with_levels: true } })
    expect([3601, 86_401].map((later) => models.listingStale(costly, 1000 + later))).toEqual([false, true])
    expect(models.listingStale(settings('cursor', { listed: listing([], 1100) }), 1100)).toBe(true)
  })
})
