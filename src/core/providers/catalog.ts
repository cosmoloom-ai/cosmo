import type { AgentKind, AgentSpec, Connection, ModelListing, OwnAgent, OwnKind, PermissionFlags, PromptMode, Reply } from './types'

// Every fact here comes from the agent's own documentation or `--help`. A capability the CLI does not document is left out,
// so Cosmo never passes a flag the agent lacks. The order is the order agent pickers list them in.

const NO_PERMISSIONS: PermissionFlags = { plan: null, ask: null, accept_edits: null, auto: null, full: null, full_env: null }

const TO_HIGH = ['low', 'medium', 'high']
const TO_XHIGH = [...TO_HIGH, 'xhigh']
const TO_MAX = [...TO_XHIGH, 'max']
const FROM_OFF = ['off', 'minimal', ...TO_MAX]
const FROM_NONE = ['none', 'minimal', ...TO_MAX]

/** The first prompt as a positional argument, plain or after `--`. */
const ARG: PromptMode = { kind: 'arg', separator: false }
const ARG_AFTER_DASHES: PromptMode = { kind: 'arg', separator: true }
const flag = (value: string): PromptMode => ({ kind: 'flag', value })

const effort = (name: string, levels: string[]): AgentSpec['effort'] => ({ kind: 'value', flag: name, levels })
const lists = (args: string[], reply: Reply, program: string | null = null): ModelListing => ({ program, args, reply })

const speaks = (protocol: Connection['protocol'], args: string[], more: Partial<Connection> = {}): Connection => (
  { protocol, program: null, args, modes: {}, same_sessions: false, ...more }
)
/** An agent that speaks the Agent Client Protocol by itself. */
const acp = (...args: string[]): Connection => speaks('acp', args)

/** Permission flags of a CLI whose only documented mode is "never ask". */
const neverAsk = (...full: string[]): Partial<PermissionFlags> => ({ full })

const CLAUDE_PERMISSIONS: Partial<PermissionFlags> = {
  ask: ['--permission-mode', 'default'],
  // It judges each command by itself, and stops or asks when one is risky.
  auto: ['--permission-mode', 'auto'],
  full: ['--dangerously-skip-permissions']
}

/** Claude answers a `list_models` control request in print mode (`--verbose` is required with stream-json output). */
const CLAUDE_MODELS = lists(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], 'claude_control')

type Names = Pick<AgentSpec, 'id' | 'catalog_id' | 'name' | 'vendor' | 'command' | 'homepage'>
type Entry = Names & Partial<Omit<AgentSpec, 'permissions' | keyof Names>> & { permissions?: Partial<PermissionFlags>; key?: [env: string, slot: string] }

const ENTRIES: Entry[] = [
  {
    id: 'claude_code', catalog_id: 'claude', name: 'Claude Code', vendor: 'Anthropic', command: 'claude', homepage: 'https://code.claude.com/docs',
    level: 'deep', trust: 'claude', prompt: ARG_AFTER_DASHES,
    permissions: { ...CLAUDE_PERMISSIONS, plan: ['--permission-mode', 'plan'] },
    model_flag: '--model', effort: effort('--effort', TO_MAX), list_models: CLAUDE_MODELS, resume: '--resume {id}',
    connection: speaks('claude', [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages',
      '--permission-prompt-tool', 'stdio'
    ], { same_sessions: true }),
    key: ['ANTHROPIC_API_KEY', 'anthropic'], api: 'anthropic',
    install: 'curl -fsSL https://claude.ai/install.sh | bash', install_windows: 'https://claude.ai/install.ps1'
  },
  {
    id: 'codex', catalog_id: 'codex', name: 'Codex', vendor: 'OpenAI', command: 'codex', homepage: 'https://github.com/openai/codex',
    level: 'deep', trust: 'codex', prompt: ARG_AFTER_DASHES,
    permissions: {
      // On-request approvals in a read-only sandbox, reviewed by the user.
      ask: ['-a', 'on-request', '-s', 'read-only', '-c', 'approvals_reviewer=user'],
      auto: ['--approve-for-me'],
      full: ['--dangerously-bypass-approvals-and-sandbox']
    },
    // Levels differ per model; every model takes these.
    model_flag: '--model', effort: { kind: 'codex_config', levels: TO_HIGH },
    list_models: lists(['-c', 'approval_policy=never', '-c', 'features.plugins=false', 'app-server'], 'codex_rpc'), resume: 'resume {id}',
    connection: speaks('codex', ['app-server'], { same_sessions: true }),
    key: ['OPENAI_API_KEY', 'openai'], api: 'open_ai',
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', install_windows: 'https://chatgpt.com/codex/install.ps1'
  },
  {
    id: 'antigravity', catalog_id: 'antigravity', name: 'Antigravity', vendor: 'Google', command: 'agy',
    homepage: 'https://antigravity.google/docs/getting-started?tab=cli',
    trust: 'antigravity', prompt: flag('--prompt-interactive'),
    permissions: { auto: ['--mode', 'auto'], full: ['--dangerously-skip-permissions'] },
    // `max` means a model family's top level.
    model_flag: '--model', effort: effort('--effort', ['none', ...TO_MAX]), list_models: lists(['models'], 'tab_separated'), resume: '--conversation {id}',
    connection: speaks('acp', ['acp'], { modes: { auto: 'auto' }, same_sessions: true }),
    key: ['GEMINI_API_KEY', 'google'], api: 'gemini',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', install_windows: 'https://antigravity.google/cli/install.ps1'
  },
  {
    id: 'ollama', catalog_id: 'ollama', name: 'Ollama', vendor: 'Ollama', command: 'ollama', homepage: 'https://ollama.com/download',
    level: 'deep', launch_args: ['ollama'], prompt: ARG_AFTER_DASHES,
    // Plan only reads; Auto writes files without asking; Full also runs commands.
    permissions: { plan: ['--read-only'], accept_edits: ['--auto-edit'], full: ['--allow-all'] },
    model_flag: '--model', resume: '--resume {id}'
  },
  {
    // Claude Code managing its own teammates in one terminal. Not supported on Windows or WSL.
    id: 'claude_agent_teams', catalog_id: 'claude-agent-teams', name: 'Claude Agent Teams', vendor: 'Anthropic', command: 'claude',
    homepage: 'https://code.claude.com/docs/en/agent-teams',
    unix_only: true, trust: 'claude', permissions: CLAUDE_PERMISSIONS,
    model_flag: '--model', effort: effort('--effort', TO_MAX), list_models: CLAUDE_MODELS, key: ['ANTHROPIC_API_KEY', 'anthropic']
  },
  {
    id: 'copilot', catalog_id: 'copilot', name: 'GitHub Copilot CLI', vendor: 'GitHub', command: 'copilot',
    homepage: 'https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli',
    trust: 'copilot', prompt: flag('-i'), permissions: neverAsk('--yolo'),
    model_flag: '--model', effort: effort('--reasoning-effort', FROM_NONE), list_models: lists(['help', 'config'], 'copilot_help'), resume: '--resume={id}',
    key: ['COPILOT_GITHUB_TOKEN', 'github_copilot'], install: 'curl -fsSL https://gh.io/copilot-install | bash',
    connection: acp('--acp', '--stdio')
  },
  {
    id: 'cursor', catalog_id: 'cursor', name: 'Cursor CLI', vendor: 'Cursor', command: 'cursor-agent', homepage: 'https://cursor.com/cli',
    trust: 'cursor', prompt: ARG, permissions: { auto: ['--auto-review'], full: ['--yolo'] },
    model_flag: '--model', list_models: lists(['--list-models'], 'dash_labelled'), resume: '--resume {id}',
    key: ['CURSOR_API_KEY', 'cursor'], install: 'curl https://cursor.com/install -fsS | bash',
    connection: acp('acp')
  },
  {
    id: 'opencode', catalog_id: 'opencode', name: 'OpenCode', vendor: 'OpenCode', command: 'opencode', homepage: 'https://opencode.ai/docs/cli/',
    prompt: flag('--prompt'), model_flag: '--model', list_models: lists(['models'], 'id_per_line'), resume: '--session {id}',
    install: 'curl -fsSL https://opencode.ai/install | bash',
    connection: speaks('acp', ['acp'], { same_sessions: true })
  },
  {
    id: 'opencode2', catalog_id: 'opencode2', name: 'OpenCode 2', vendor: 'OpenCode', command: 'opencode2', homepage: 'https://opencode.ai/v2/docs/',
    launch_args: ['--standalone'], prompt: flag('--prompt'), model_flag: '--model', list_models: lists(['models'], 'id_per_line'), resume: '--session {id}'
  },
  {
    id: 'grok', catalog_id: 'grok', name: 'Grok', vendor: 'xAI', command: 'grok', homepage: 'https://x.ai/cli',
    prompt: ARG_AFTER_DASHES, permissions: { ask: ['--permission-mode', 'default'], full: ['--permission-mode', 'bypassPermissions'] },
    // Which levels there are depends on the account and the model, and `grok models` does not say: only a session does. It refuses the others.
    model_flag: '--model', effort: effort('--effort', []), list_models: lists(['agent', 'stdio'], 'acp'), resume: '--resume {id}',
    key: ['XAI_API_KEY', 'xai'],
    connection: acp('agent', 'stdio')
  },
  {
    id: 'kimi', catalog_id: 'kimi', name: 'Kimi Code', vendor: 'Moonshot', command: 'kimi', aliases: ['kimi-code'],
    homepage: 'https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html',
    // `--auto` never asks (`--yolo` still asks in some cases).
    trust: 'kimi', permissions: neverAsk('--auto'),
    model_flag: '--model', effort: { kind: 'env', name: 'KIMI_MODEL_THINKING_EFFORT', levels: TO_MAX },
    list_models: lists(['provider', 'list', '--json'], 'kimi_json'), resume: '--session {id}',
    install: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
    connection: acp('acp')
  },
  {
    id: 'qwen_code', catalog_id: 'qwen-code', name: 'Qwen Code', vendor: 'Qwen', command: 'qwen', homepage: 'https://github.com/QwenLM/qwen-code',
    trust: 'qwen_code', prompt: flag('--prompt-interactive'), permissions: neverAsk('--approval-mode', 'yolo'),
    model_flag: '--model', list_models: lists(['--acp'], 'acp'), resume: '--resume {id}',
    install: 'curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash',
    install_windows: 'https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1',
    connection: acp('--acp')
  },
  {
    id: 'kiro', catalog_id: 'kiro', name: 'Kiro', vendor: 'Kiro', command: 'kiro-cli', homepage: 'https://kiro.dev/docs/cli/',
    launch_args: ['chat', '--tui'], permissions: neverAsk('--trust-all-tools'),
    model_flag: '--model', effort: effort('--effort', TO_MAX), list_models: lists(['chat', '--list-models', '--format', 'json'], 'kiro_json'),
    resume: '--resume-id {id}', key: ['KIRO_API_KEY', 'kiro'], install: 'curl -fsSL https://cli.kiro.dev/install | bash',
    connection: acp('acp')
  },
  {
    id: 'goose', catalog_id: 'goose', name: 'Goose', vendor: 'Block', command: 'goose', homepage: 'https://goose-docs.ai/docs/quickstart/',
    launch_args: ['session'], permissions: { full_env: ['GOOSE_MODE', 'auto'] }, model_flag: '--model', list_models: lists(['acp'], 'acp'),
    install: 'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash',
    install_windows: 'https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1',
    connection: acp('acp')
  },
  {
    id: 'aider', catalog_id: 'aider', name: 'Aider', vendor: 'Aider', command: 'aider', homepage: 'https://aider.chat/docs/',
    permissions: neverAsk('--yes-always'), model_flag: '--model', effort: effort('--reasoning-effort', TO_HIGH)
  },
  {
    id: 'amp', catalog_id: 'amp', name: 'Amp', vendor: 'Amp', command: 'amp', homepage: 'https://ampcode.com/manual#install',
    permissions: neverAsk('--dangerously-allow-all'), key: ['AMP_API_KEY', 'amp']
  },
  {
    id: 'kilocode', catalog_id: 'kilo', name: 'Kilocode', vendor: 'Kilo', command: 'kilo', homepage: 'https://kilo.ai/docs/cli',
    model_flag: '--model', list_models: lists(['models', '--verbose'], 'id_then_json'), install: 'curl -fsSL https://kilo.ai/cli/install | bash'
  },
  {
    id: 'cline', catalog_id: 'cline', name: 'Cline', vendor: 'Cline', command: 'cline', homepage: 'https://docs.cline.bot/cline-cli/overview',
    permissions: neverAsk('--auto-approve', 'true'), model_flag: '--model', effort: effort('--thinking', ['none', ...TO_XHIGH]),
    list_models: lists(['--acp'], 'acp'), install: 'npm install -g cline',
    connection: acp('--acp')
  },
  {
    // The executable is `cn` (`continue` is a shell keyword).
    id: 'continue', catalog_id: 'continue', name: 'Continue', vendor: 'Continue', command: 'cn', homepage: 'https://docs.continue.dev/cli/quickstart',
    permissions: neverAsk('--allow', '*'), key: ['CONTINUE_API_KEY', 'continue']
  },
  {
    id: 'droid', catalog_id: 'droid', name: 'Droid', vendor: 'Factory', command: 'droid', homepage: 'https://docs.factory.ai/cli/getting-started/quickstart',
    prompt: ARG, permissions: neverAsk('--auto', 'high'), resume: '--resume {id}', key: ['FACTORY_API_KEY', 'factory'],
    install: 'curl -fsSL https://app.factory.ai/cli | sh'
  },
  {
    id: 'crush', catalog_id: 'crush', name: 'Charm Crush', vendor: 'Charm', command: 'crush', homepage: 'https://github.com/charmbracelet/crush',
    permissions: neverAsk('--yolo')
  },
  {
    id: 'auggie', catalog_id: 'aug', name: 'Auggie', vendor: 'Augment', command: 'auggie', homepage: 'https://docs.augmentcode.com/cli/overview',
    model_flag: '--model', effort: effort('--thinking', TO_HIGH), list_models: lists(['model', 'list', '--json'], 'omp_json'),
    key: ['AUGMENT_SESSION_AUTH', 'augment'], install: 'npm install -g @augmentcode/auggie',
    connection: acp('--acp')
  },
  {
    id: 'devin', catalog_id: 'devin', name: 'Devin', vendor: 'Devin', command: 'devin', homepage: 'https://devin.ai/cli',
    prompt: ARG_AFTER_DASHES, permissions: neverAsk('--permission-mode', 'bypass', '--respect-workspace-trust', 'false'),
    model_flag: '--model', list_models: lists(['acp'], 'acp'), resume: '--resume {id}',
    install: 'curl -fsSL https://cli.devin.ai/install.sh | bash', install_windows: 'https://cli.devin.ai/install.ps1',
    connection: acp('acp')
  },
  {
    id: 'mistral_vibe', catalog_id: 'mistral-vibe', name: 'Mistral Vibe', vendor: 'Mistral', command: 'vibe', aliases: ['mistral-vibe'],
    homepage: 'https://github.com/mistralai/mistral-vibe',
    permissions: neverAsk('--agent', 'auto-approve'), model_flag: '--model', effort: effort('--thinking', FROM_OFF), list_models: lists([], 'acp', 'vibe-acp'),
    key: ['MISTRAL_API_KEY', 'mistral'],
    connection: speaks('acp', [], { program: 'vibe-acp' })
  },
  {
    id: 'deepseek_harness', catalog_id: 'dsh', name: 'DeepSeek Harness', vendor: 'DeepSeek Harness', command: 'dsh-tui', aliases: ['dst'], requires: ['dsh'],
    homepage: 'https://deepseek-harness.github.io/deepseek-harness/',
    // Without a folder argument the first start opens the session browser.
    launch_args: ['.'], permissions: { full_env: ['DSH_PERMISSION_MODE', 'danger-full-access'] }, resume: '--backend=dsh --resume {id}',
    key: ['DEEPSEEK_API_KEY', 'deepseek'], install: 'npm install -g @deepseek-ai/dsh && npm install -g @deepseek-harness-tui/dsh-tui'
  },
  {
    // Needs Node 22 or newer.
    id: 'reasonix', catalog_id: 'reasonix', name: 'Reasonix', vendor: 'Reasonix', command: 'reasonix', homepage: 'https://github.com/esengine/DeepSeek-Reasonix',
    model_flag: '--model', effort: effort('--effort', TO_HIGH), list_models: lists(['doctor', '--json'], 'reasonix_json'), install: 'npm install -g reasonix'
  },
  {
    id: 'qoder', catalog_id: 'qoder', name: 'Qoder CLI', vendor: 'Qoder', command: 'qodercli', aliases: ['qoder'], homepage: 'https://docs.qoder.com/cli/overview',
    trust: 'qoder', prompt: flag('--prompt-interactive'), permissions: neverAsk('--dangerously-skip-permissions'),
    model_flag: '--model', effort: effort('--reasoning-effort', TO_HIGH), list_models: lists(['--list-models'], 'name_then_id'), resume: '--resume {id}',
    key: ['QODER_PERSONAL_ACCESS_TOKEN', 'qoder'],
    connection: acp('--acp')
  },
  {
    id: 'qoder_cn', catalog_id: 'qoder-cn', name: 'Qoder CLI China', vendor: 'Qoder', command: 'qoderclicn', aliases: ['qodercn'],
    homepage: 'https://docs.qoder.cn/cli/overview',
    trust: 'qoder_cn', prompt: flag('--prompt-interactive'), permissions: neverAsk('--dangerously-skip-permissions'),
    model_flag: '--model', effort: effort('--reasoning-effort', TO_HIGH), list_models: lists(['--list-models'], 'name_then_id'), resume: '--resume {id}',
    install: 'curl -fsSL https://qoder.com.cn/install | bash', install_windows: 'https://qoder.com.cn/install.ps1'
  },
  {
    id: 'zcode', catalog_id: 'zcode', name: 'ZCode', vendor: 'Z.ai', command: 'zcode', homepage: 'https://zcode.z.ai/en/docs',
    permissions: neverAsk('--mode', 'yolo'), resume: '--resume {id}'
  },
  {
    id: 'codebuddy', catalog_id: 'codebuddy', name: 'CodeBuddy', vendor: 'Tencent', command: 'codebuddy', aliases: ['cbc'],
    homepage: 'https://www.codebuddy.ai/cli',
    prompt: ARG, permissions: neverAsk('--dangerously-skip-permissions'),
    model_flag: '--model', effort: effort('--effort', ['minimal', ...TO_MAX]), list_models: lists(['--help'], 'supported_in_help'), resume: '--resume {id}',
    key: ['CODEBUDDY_API_KEY', 'codebuddy'], install: 'npm install -g @tencent-ai/codebuddy-code'
  },
  {
    id: 'codebuff', catalog_id: 'codebuff', name: 'Codebuff', vendor: 'Codebuff', command: 'codebuff',
    homepage: 'https://www.codebuff.com/docs/help/quick-start'
  },
  { id: 'freebuff', catalog_id: 'freebuff', name: 'Freebuff', vendor: 'Freebuff', command: 'freebuff', homepage: 'https://freebuff.com/cli' },
  {
    id: 'command_code', catalog_id: 'command-code', name: 'Command Code', vendor: 'Command Code', command: 'command-code',
    homepage: 'https://commandcode.ai/docs/quickstart',
    // `--trust` skips its first-run trust question.
    launch_args: ['--trust'], prompt: ARG, permissions: neverAsk('--yolo'),
    // Each model takes some of the levels and refuses the others.
    model_flag: '--model', effort: effort('--effort', ['low', 'high']), list_models: lists(['--list-models'], 'id_and_note')
  },
  {
    // Resumes from a transcript path rather than an id.
    id: 'pi', catalog_id: 'pi', name: 'Pi', vendor: 'Pi', command: 'pi', homepage: 'https://pi.dev',
    prompt: ARG, model_flag: '--model', effort: effort('--thinking', FROM_OFF), list_models: lists(['--list-models'], 'table'), resume: '--session {id}'
  },
  {
    // No resume: it needs profile-specific transcript arguments.
    id: 'omp', catalog_id: 'omp', name: 'OMP', vendor: 'OMP', command: 'omp', homepage: 'https://omp.sh',
    prompt: ARG, model_flag: '--model', effort: effort('--thinking', FROM_OFF), list_models: lists(['models', '--json'], 'omp_json')
  },
  {
    // Resumes from a transcript path.
    id: 'prime_agent', catalog_id: 'prime-agent', name: 'Prime Agent', vendor: 'Prime Intellect', command: 'prime-agent',
    homepage: 'https://github.com/PrimeIntellect-ai/prime-agent',
    prompt: ARG_AFTER_DASHES, model_flag: '--model', effort: effort('--thinking', FROM_OFF), list_models: lists(['model', 'list'], 'table'),
    resume: '--resume {id}'
  },
  {
    id: 'ante', catalog_id: 'ante', name: 'Ante', vendor: 'Antigma Labs', command: 'ante', homepage: 'https://github.com/AntigmaLabs/ante-preview',
    permissions: neverAsk('--yolo'), provider_flag: '--provider', model_flag: '--model', effort: effort('--effort', ['min', ...TO_MAX]),
    list_models: lists(['catalog'], 'ante_json')
  },
  {
    id: 'autohand', catalog_id: 'autohand', name: 'Autohand Code', vendor: 'Autohand', command: 'autohand', homepage: 'https://github.com/autohandai/code-cli',
    permissions: neverAsk('--unrestricted'), model_flag: '--model', list_models: lists(['--acp'], 'acp'),
    connection: acp('--acp')
  },
  {
    id: 'minimax_code', catalog_id: 'minimax-code', name: 'MiniMax Code', vendor: 'MiniMax', command: 'mcode', homepage: 'https://agent.minimax.io/download',
    prompt: ARG_AFTER_DASHES, model_flag: '--model', list_models: lists(['acp'], 'acp'),
    connection: acp('acp')
  },
  {
    // Documented for macOS and Linux.
    id: 'muse', catalog_id: 'muse', name: 'Muse Code', vendor: 'Meta', command: 'muse', homepage: 'https://dev.meta.ai/docs/muse-code',
    unix_only: true, launch_args: ['--trust-workspace'], permissions: neverAsk('--yolo'),
    model_flag: '--model', effort: effort('--reasoning-effort', [...FROM_NONE, 'ultra']), list_models: lists(['acp', '--no-session-log'], 'acp'),
    resume: 'resume {id}',
    connection: acp('acp')
  },
  {
    id: 'hermes', catalog_id: 'hermes', name: 'Hermes', vendor: 'Nous Research', command: 'hermes', homepage: 'https://hermes-agent.nousresearch.com/docs/',
    launch_args: ['chat', '--tui'], prompt: { kind: 'joined', value: '--query=' }, permissions: neverAsk('--yolo'), model_flag: '--model',
    resume: '--resume {id}', install: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash'
  },
  {
    id: 'rovo_dev', catalog_id: 'rovo', name: 'Rovo Dev', vendor: 'Atlassian', command: 'acli',
    homepage: 'https://support.atlassian.com/rovo/docs/install-and-run-rovo-dev-cli-on-your-device/',
    launch_args: ['rovodev', 'run'], permissions: neverAsk('--yolo')
  },
  {
    id: 'openclaw', catalog_id: 'openclaw', name: 'OpenClaw', vendor: 'OpenClaw', command: 'openclaw', homepage: 'https://github.com/openclaw/openclaw',
    launch_args: ['tui'], prompt: flag('--message'), effort: effort('--thinking', ['off', 'minimal', ...TO_HIGH])
  },
  {
    // `traecli` is TRAE CN's own name; another project installs `trae-cli`.
    id: 'trae', catalog_id: 'trae', name: 'Trae', vendor: 'Trae', command: 'traecli', homepage: 'https://docs.trae.cn/cli_get-started-with-trae-cli',
    prompt: ARG_AFTER_DASHES, permissions: neverAsk('--yolo')
  },
  {
    id: 'mimo_code', catalog_id: 'mimo-code', name: 'MiMo Code', vendor: 'Xiaomi', command: 'mimo', homepage: 'https://mimo.xiaomi.com/coder',
    prompt: flag('--prompt'), model_flag: '--model', list_models: lists(['models', '--verbose'], 'id_then_json'), resume: '--session {id}',
    install: 'curl -fsSL https://mimo.xiaomi.com/install | bash', install_windows: 'https://mimo.xiaomi.com/install.ps1'
  },
  {
    id: 'openclaude', catalog_id: 'openclaude', name: 'OpenClaude', vendor: 'OpenClaude', command: 'openclaude', homepage: 'https://openclaude.gitlawb.com/',
    prompt: ARG, permissions: neverAsk('--dangerously-skip-permissions'), model_flag: '--model', effort: effort('--effort', TO_MAX)
  },
  {
    id: 'jcode', catalog_id: 'jcode', name: 'Jcode', vendor: 'Jcode', command: 'jcode', homepage: 'https://github.com/1jehuang/jcode',
    model_flag: '--model', list_models: lists(['--no-update', '--quiet', 'model', 'list'], 'id_per_line'), resume: '--resume {id}'
  }
]

const complete = ({ key, permissions, ...entry }: Entry): AgentSpec => ({
  level: 'terminal',
  aliases: [],
  requires: [],
  launch_args: [],
  prompt: { kind: 'type' },
  permissions: { ...NO_PERMISSIONS, ...permissions },
  model_flag: null,
  provider_flag: null,
  effort: null,
  resume: null,
  key_env: key?.[0] ?? null,
  key_slot: key?.[1] ?? null,
  api: null,
  install: null,
  install_windows: null,
  unix_only: false,
  list_models: null,
  connection: null,
  only_connected: false,
  trust: null,
  ...entry
})

/** The agents Cosmo knows by itself. The window reads them too, so nothing here asks the disk; `specs.ts` adds those of the user. */
export const CATALOGUE: ReadonlyMap<AgentKind, AgentSpec> = new Map(ENTRIES.map((entry) => [entry.id, complete(entry)]))

/** The id of an agent the user added. One that is gone still counts: its old conversations are not those of another agent. */
export const isOwn = (id: string): id is OwnKind => /^own:[a-z0-9][a-z0-9-]*$/.test(id)

/** `own:junie` → `junie`. */
export const slugOf = (id: string): string => id.replace(/^own:/, '')

/** What is known about an agent the user added: how it is started, and that it speaks the protocol. */
export const ownSpec = ({ id, name, command, args, homepage }: Omit<OwnAgent, 'env' | 'offer'>): AgentSpec =>
  complete({ id, catalog_id: slugOf(id), name, vendor: '', command, homepage, list_models: lists(args, 'acp'), connection: acp(...args), only_connected: true })

/** Whether Cosmo can say which model it runs on: by a flag, or once it is connected. */
export const takesModel = ({ model_flag, only_connected }: AgentSpec): boolean => model_flag !== null || only_connected

/** Whether the agent exists for this system. */
export const availableHere = ({ unix_only }: AgentSpec): boolean => !(unix_only && process.platform === 'win32')
