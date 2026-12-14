//! Every CLI coding agent Cosmo knows how to run, written as one builder
//! chain per agent. Each fact (executable, flags, install command, docs
//! page) comes from the agent's own documentation or `--help`; a capability
//! the CLI does not document is simply not set, so Cosmo never passes a
//! flag the agent lacks.
//!
//! The first four entries' positions are the `AgentKind` constants; the
//! order of the rest is the order agent pickers list them in.

use super::models::{ModelListing, Reply};
use super::{AgentSpec, Api, EffortFlag, Level, PermissionFlags, PromptMode, TrustPreset};

/// No permission mode documented.
const NONE: PermissionFlags = PermissionFlags { plan: None, ask: None, accept_edits: None, auto: None, full: None, full_env: None };

/// An agent under construction.
struct Entry(AgentSpec);

/// A terminal agent with nothing but its names and executable.
const fn agent(id: &'static str, key: &'static str, name: &'static str, vendor: &'static str, command: &'static str) -> Entry {
    Entry(AgentSpec {
        id,
        catalog_id: key,
        name,
        vendor,
        level: Level::Terminal,
        command,
        aliases: &[],
        requires: &[],
        launch_args: &[],
        prompt: PromptMode::Type,
        permissions: NONE,
        model_flag: None,
        effort: None,
        resume: None,
        key_env: None,
        key_slot: None,
        api: None,
        install: None,
        install_windows: None,
        homepage: "",
        unix_only: false,
        models: &[],
        list_models: None,
        trust: None,
    })
}

impl Entry {
    const fn deep(mut self) -> Self {
        self.0.level = Level::Deep;
        self
    }
    const fn aliases(mut self, names: &'static [&'static str]) -> Self {
        self.0.aliases = names;
        self
    }
    /// Other executables that must be installed too.
    const fn requires(mut self, programs: &'static [&'static str]) -> Self {
        self.0.requires = programs;
        self
    }
    /// Arguments every interactive start gets first.
    const fn start_args(mut self, args: &'static [&'static str]) -> Self {
        self.0.launch_args = args;
        self
    }
    const fn prompt(mut self, how: PromptMode) -> Self {
        self.0.prompt = how;
        self
    }
    /// The first prompt as a positional argument (`--` first when `dashes`).
    const fn prompt_arg(self, dashes: bool) -> Self {
        self.prompt(PromptMode::Arg { separator: dashes })
    }
    const fn prompt_flag(self, flag: &'static str) -> Self {
        self.prompt(PromptMode::Flag(flag))
    }
    const fn permissions(mut self, flags: PermissionFlags) -> Self {
        self.0.permissions = flags;
        self
    }
    /// Only a "never ask" mode.
    const fn bypass(self, flags: &'static [&'static str]) -> Self {
        self.permissions(PermissionFlags { full: Some(flags), ..NONE })
    }
    /// "Never ask" through an environment variable.
    const fn bypass_env(self, name: &'static str, value: &'static str) -> Self {
        self.permissions(PermissionFlags { full_env: Some((name, value)), ..NONE })
    }
    const fn model_flag(mut self, flag: &'static str) -> Self {
        self.0.model_flag = Some(flag);
        self
    }
    /// `<flag> <level>`, `max` standing for the CLI's highest level.
    const fn effort(mut self, flag: &'static str, max: &'static str) -> Self {
        self.0.effort = Some(EffortFlag::Value { flag, max });
        self
    }
    const fn effort_via(mut self, how: EffortFlag) -> Self {
        self.0.effort = Some(how);
        self
    }
    /// Resume arguments; `{id}` is the session id.
    const fn resume(mut self, args: &'static str) -> Self {
        self.0.resume = Some(args);
        self
    }
    /// The API key variable and the key slot it is stored in.
    const fn api_key(mut self, env: &'static str, slot: &'static str) -> Self {
        self.0.key_env = Some(env);
        self.0.key_slot = Some(slot);
        self
    }
    const fn api(mut self, api: Api) -> Self {
        self.0.api = Some(api);
        self
    }
    const fn install(mut self, command: &'static str) -> Self {
        self.0.install = Some(command);
        self
    }
    /// The PowerShell installer script's URL.
    const fn install_windows(mut self, url: &'static str) -> Self {
        self.0.install_windows = Some(url);
        self
    }
    const fn docs(mut self, url: &'static str) -> Self {
        self.0.homepage = url;
        self
    }
    const fn unix_only(mut self) -> Self {
        self.0.unix_only = true;
        self
    }
    /// Models offered when the CLI cannot list its own.
    const fn models(mut self, models: &'static [(&'static str, &'static str)]) -> Self {
        self.0.models = models;
        self
    }
    /// The command that prints the CLI's models and its output's shape.
    const fn lists_models(mut self, args: &'static [&'static str], reply: Reply) -> Self {
        self.0.list_models = Some(ModelListing { args, reply });
        self
    }
    const fn trust(mut self, preset: TrustPreset) -> Self {
        self.0.trust = Some(preset);
        self
    }
    const fn done(self) -> AgentSpec {
        self.0
    }
}

/// Claude Code's permission modes (`--permission-mode`).
const CLAUDE_MODES: PermissionFlags = PermissionFlags {
    plan: Some(&["--permission-mode", "plan"]),
    ask: Some(&["--permission-mode", "default"]),
    accept_edits: Some(&["--permission-mode", "acceptEdits"]),
    auto: Some(&["--permission-mode", "auto"]),
    full: Some(&["--dangerously-skip-permissions"]),
    full_env: None,
};

const CLAUDE_MODELS: &[(&str, &str)] = &[("claude-opus-5-5", "Opus 5.5"), ("claude-sonnet-5-5", "Sonnet 5.5"), ("claude-haiku-5-5", "Haiku 5.5"), ("claude-fable-5-2", "Fable 5.2")];

/// Claude answers a `list_models` control request in print mode with
/// stream-json both ways (`--verbose` is required with stream-json output).
const CLAUDE_LIST: &[&str] = &["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];

const OPENCODE_MODELS: &[(&str, &str)] = &[("opencode/gpt-5.4-mini", "OpenCode GPT 5.4 Mini")];

const CODEX_MODES: PermissionFlags = PermissionFlags {
    // Asking: on-request approvals in a read-only sandbox, reviewed by the user.
    ask: Some(&["-a", "on-request", "-s", "read-only", "-c", "approvals_reviewer=user"]),
    // Automatic approval review.
    auto: Some(&["--approve-for-me"]),
    full: Some(&["--dangerously-bypass-approvals-and-sandbox"]),
    ..NONE
};

pub(super) static AGENTS: &[AgentSpec] = &[
    // ---- deep integration (Claude Code, Codex) and Antigravity ------------------
    agent("claude_code", "claude", "Claude Code", "Anthropic", "claude")
        .deep()
        .trust(TrustPreset::Claude)
        .prompt_arg(true)
        .permissions(CLAUDE_MODES)
        .model_flag("--model")
        .effort("--effort", "max")
        .resume("--resume {id}")
        .api_key("ANTHROPIC_API_KEY", "anthropic")
        .api(Api::Anthropic)
        .install("curl -fsSL https://claude.ai/install.sh | bash")
        .install_windows("https://claude.ai/install.ps1")
        .docs("https://code.claude.com/docs")
        .models(CLAUDE_MODELS)
        .lists_models(CLAUDE_LIST, Reply::ClaudeControl)
        .done(),
    agent("codex", "codex", "Codex", "OpenAI", "codex")
        .deep()
        .trust(TrustPreset::Codex)
        .prompt_arg(true)
        .permissions(CODEX_MODES)
        .model_flag("--model")
        // Levels differ per model; every model takes `high`.
        .effort_via(EffortFlag::CodexConfig { max: "high" })
        .resume("resume {id}")
        .api_key("OPENAI_API_KEY", "openai")
        .api(Api::OpenAi)
        .install("curl -fsSL https://chatgpt.com/codex/install.sh | sh")
        .install_windows("https://chatgpt.com/codex/install.ps1")
        .docs("https://github.com/openai/codex")
        .models(&[("gpt-5.6-sol", "GPT-5.6 Sol"), ("gpt-5.6-terra", "GPT-5.6 Terra"), ("gpt-5.6-luna", "GPT-5.6 Luna"), ("gpt-5.5", "GPT-5.5"), ("gpt-5.2-codex", "GPT-5.2 Codex")])
        // `model/list` on the app-server, never approving anything, plugins off.
        .lists_models(&["-c", "approval_policy=never", "-c", "features.plugins=false", "app-server"], Reply::CodexRpc)
        .done(),
    agent("antigravity", "antigravity", "Antigravity", "Google", "agy")
        .trust(TrustPreset::Antigravity)
        .prompt_flag("--prompt-interactive")
        .permissions(PermissionFlags { auto: Some(&["--mode", "auto"]), full: Some(&["--dangerously-skip-permissions"]), ..NONE })
        .model_flag("--model")
        // none|low|medium|high|xhigh|max; Max means a family's top level.
        .effort("--effort", "max")
        .resume("--conversation {id}")
        .lists_models(&["models"], Reply::TabSeparated)
        // The Google key slot is shared with other Google agents.
        .api_key("GEMINI_API_KEY", "google")
        .api(Api::Gemini)
        .install("curl -fsSL https://antigravity.google/cli/install.sh | bash")
        .install_windows("https://antigravity.google/cli/install.ps1")
        .docs("https://antigravity.google/docs/getting-started?tab=cli")
        .done(),
    agent("ollama", "ollama", "Ollama", "Ollama", "ollama")
        .deep()
        .start_args(&["ollama"])
        .prompt_arg(true)
        // Plan reads only; Auto writes files without asking; Full also runs commands.
        .permissions(PermissionFlags { plan: Some(&["--read-only"]), accept_edits: Some(&["--auto-edit"]), full: Some(&["--allow-all"]), ..NONE })
        .model_flag("--model")
        .resume("--resume {id}")
        .docs("https://ollama.com/download")
        .done(),
    // ---- terminal agents, in the order pickers list them -----------------------
    // Claude Code managing its own teammates in one terminal.
    agent("claude_agent_teams", "claude-agent-teams", "Claude Agent Teams", "Anthropic", "claude")
        .trust(TrustPreset::Claude)
        .permissions(PermissionFlags { plan: None, ..CLAUDE_MODES })
        .model_flag("--model")
        .effort("--effort", "max")
        .api_key("ANTHROPIC_API_KEY", "anthropic")
        .docs("https://code.claude.com/docs/en/agent-teams")
        .models(CLAUDE_MODELS)
        .lists_models(CLAUDE_LIST, Reply::ClaudeControl)
        // Not supported on Windows or WSL.
        .unix_only()
        .done(),
    agent("copilot", "copilot", "GitHub Copilot CLI", "GitHub", "copilot")
        .trust(TrustPreset::Copilot)
        .prompt_flag("-i")
        .bypass(&["--yolo"])
        .model_flag("--model")
        .effort("--reasoning-effort", "max")
        .resume("--resume={id}")
        .install("curl -fsSL https://gh.io/copilot-install | bash")
        .api_key("COPILOT_GITHUB_TOKEN", "github_copilot")
        .docs("https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli")
        // Copilot shows its models only inside a session (filtered by plan),
        // so these are the hosted ones.
        .models(&[
            ("auto", "Auto"),
            ("claude-haiku-4.5", "Claude Haiku 4.5"),
            ("claude-sonnet-4.5", "Claude Sonnet 4.5"),
            ("claude-sonnet-4.6", "Claude Sonnet 4.6"),
            ("claude-opus-4.5", "Claude Opus 4.5"),
            ("claude-opus-4.6", "Claude Opus 4.6"),
            ("claude-opus-4.6-fast", "Claude Opus 4.6 Fast"),
            ("claude-opus-4.7", "Claude Opus 4.7"),
            ("gpt-4.1", "GPT-4.1"),
            ("gpt-5-mini", "GPT-5 Mini"),
            ("gpt-5.2", "GPT-5.2"),
            ("gpt-5.2-codex", "GPT-5.2 Codex"),
            ("gpt-5.3-codex", "GPT-5.3 Codex"),
            ("gpt-5.4", "GPT-5.4"),
            ("gpt-5.4-mini", "GPT-5.4 Mini"),
            ("gpt-5.5", "GPT-5.5"),
        ])
        .done(),
    agent("cursor", "cursor", "Cursor CLI", "Cursor", "cursor-agent")
        .trust(TrustPreset::Cursor)
        .prompt_arg(false)
        .permissions(PermissionFlags { auto: Some(&["--auto-review"]), full: Some(&["--yolo"]), ..NONE })
        .model_flag("--model")
        .resume("--resume {id}")
        .install("curl https://cursor.com/install -fsS | bash")
        .api_key("CURSOR_API_KEY", "cursor")
        .docs("https://cursor.com/cli")
        .models(&[("auto", "Auto")])
        .lists_models(&["--list-models"], Reply::DashLabelled)
        .done(),
    // `opencode models` prints one `provider/model` per line (2.x has no --verbose).
    agent("opencode", "opencode", "OpenCode", "OpenCode", "opencode")
        .prompt_flag("--prompt")
        .model_flag("--model")
        .resume("--session {id}")
        .install("curl -fsSL https://opencode.ai/install | bash")
        .docs("https://opencode.ai/docs/cli/")
        .models(OPENCODE_MODELS)
        .lists_models(&["models"], Reply::IdPerLine)
        .done(),
    agent("opencode2", "opencode2", "OpenCode 2", "OpenCode", "opencode2")
        .start_args(&["--standalone"])
        .prompt_flag("--prompt")
        .model_flag("--model")
        .resume("--session {id}")
        .docs("https://opencode.ai/v2/docs/")
        .models(OPENCODE_MODELS)
        .lists_models(&["models"], Reply::IdPerLine)
        .done(),
    agent("grok", "grok", "Grok", "xAI", "grok")
        .prompt_arg(true)
        .permissions(PermissionFlags { ask: Some(&["--permission-mode", "default"]), full: Some(&["--permission-mode", "bypassPermissions"]), ..NONE })
        .model_flag("--model")
        .effort("--effort", "xhigh")
        .resume("--resume {id}")
        .api_key("XAI_API_KEY", "xai")
        .docs("https://x.ai/cli")
        .models(&[("grok-4.7", "Grok 4.7"), ("grok-4.6", "Grok 4.6"), ("grok-4.5", "Grok 4.5")])
        .lists_models(&["models"], Reply::Bulleted)
        .done(),
    agent("kimi", "kimi", "Kimi Code", "Moonshot", "kimi")
        .trust(TrustPreset::Kimi)
        .aliases(&["kimi-code"])
        // `--auto` never asks (`--yolo` still asks in some cases).
        .bypass(&["--auto"])
        .model_flag("--model")
        .resume("--session {id}")
        .install("curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash")
        .docs("https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html")
        // provider/model ids; Kimi lists models only inside a session.
        .models(&[("kimi-code/kimi-for-coding", "Kimi K2.6"), ("kimi-code/k3", "Kimi K3")])
        .done(),
    agent("qwen_code", "qwen-code", "Qwen Code", "Qwen", "qwen")
        .trust(TrustPreset::QwenCode)
        .prompt_flag("--prompt-interactive")
        .model_flag("--model")
        .bypass(&["--approval-mode", "yolo"])
        .resume("--resume {id}")
        .install("curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash")
        .install_windows("https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1")
        .docs("https://github.com/QwenLM/qwen-code")
        .lists_models(&["--list-models"], Reply::NameThenId)
        .done(),
    agent("kiro", "kiro", "Kiro", "Kiro", "kiro-cli")
        .start_args(&["chat", "--tui"])
        .model_flag("--model")
        .bypass(&["--trust-all-tools"])
        .resume("--resume-id {id}")
        .install("curl -fsSL https://cli.kiro.dev/install | bash")
        .api_key("KIRO_API_KEY", "kiro")
        .docs("https://kiro.dev/docs/cli/")
        .lists_models(&["chat", "--list-models", "--format", "json"], Reply::KiroJson)
        .done(),
    // Goose's "never ask" is the GOOSE_MODE variable.
    agent("goose", "goose", "Goose", "Block", "goose")
        .start_args(&["session"])
        .bypass_env("GOOSE_MODE", "auto")
        .install("curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash")
        .install_windows("https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1")
        .docs("https://goose-docs.ai/docs/quickstart/")
        .done(),
    agent("aider", "aider", "Aider", "Aider", "aider").model_flag("--model").bypass(&["--yes-always"]).docs("https://aider.chat/docs/").done(),
    agent("amp", "amp", "Amp", "Amp", "amp").bypass(&["--dangerously-allow-all"]).api_key("AMP_API_KEY", "amp").docs("https://ampcode.com/manual#install").done(),
    agent("kilocode", "kilo", "Kilocode", "Kilo", "kilo")
        .install("curl -fsSL https://kilo.ai/cli/install | bash")
        .docs("https://kilo.ai/docs/cli")
        .lists_models(&["models", "--verbose"], Reply::IdThenJson)
        .done(),
    agent("cline", "cline", "Cline", "Cline", "cline").bypass(&["--auto-approve", "true"]).install("npm install -g cline").docs("https://docs.cline.bot/cline-cli/overview").done(),
    // The executable is `cn` (`continue` is a shell keyword).
    agent("continue", "continue", "Continue", "Continue", "cn").bypass(&["--allow", "*"]).api_key("CONTINUE_API_KEY", "continue").docs("https://docs.continue.dev/cli/quickstart").done(),
    agent("droid", "droid", "Droid", "Factory", "droid")
        .prompt_arg(false)
        .bypass(&["--auto", "high"])
        .resume("--resume {id}")
        .install("curl -fsSL https://app.factory.ai/cli | sh")
        .api_key("FACTORY_API_KEY", "factory")
        .docs("https://docs.factory.ai/cli/getting-started/quickstart")
        .done(),
    agent("crush", "crush", "Charm Crush", "Charm", "crush").bypass(&["--yolo"]).docs("https://github.com/charmbracelet/crush").done(),
    agent("auggie", "aug", "Auggie", "Augment", "auggie")
        .install("npm install -g @augmentcode/auggie")
        .api_key("AUGMENT_SESSION_AUTH", "augment")
        .docs("https://docs.augmentcode.com/cli/overview")
        .done(),
    agent("devin", "devin", "Devin", "Devin", "devin")
        .prompt_arg(true)
        .bypass(&["--permission-mode", "bypass", "--respect-workspace-trust", "false"])
        .resume("--resume {id}")
        .install("curl -fsSL https://cli.devin.ai/install.sh | bash")
        .install_windows("https://cli.devin.ai/install.ps1")
        .docs("https://devin.ai/cli")
        .done(),
    agent("mistral_vibe", "mistral-vibe", "Mistral Vibe", "Mistral", "vibe")
        .aliases(&["mistral-vibe"])
        .bypass(&["--agent", "auto-approve"])
        .api_key("MISTRAL_API_KEY", "mistral")
        .docs("https://github.com/mistralai/mistral-vibe")
        .done(),
    agent("deepseek_harness", "dsh", "DeepSeek Harness", "DeepSeek Harness", "dsh-tui")
        .aliases(&["dst"])
        .requires(&["dsh"])
        // Without a folder argument the first start opens the session browser.
        .start_args(&["."])
        .bypass_env("DSH_PERMISSION_MODE", "danger-full-access")
        .resume("--backend=dsh --resume {id}")
        .api_key("DEEPSEEK_API_KEY", "deepseek")
        .install("npm install -g @deepseek-ai/dsh && npm install -g @deepseek-harness-tui/dsh-tui")
        .docs("https://deepseek-harness.github.io/deepseek-harness/")
        .done(),
    // Node 22 or newer.
    agent("reasonix", "reasonix", "Reasonix", "Reasonix", "reasonix").install("npm install -g reasonix").docs("https://github.com/esengine/DeepSeek-Reasonix").done(),
    agent("qoder", "qoder", "Qoder CLI", "Qoder", "qodercli")
        .trust(TrustPreset::Qoder)
        .aliases(&["qoder"])
        .prompt_flag("--prompt-interactive")
        .bypass(&["--dangerously-skip-permissions"])
        .resume("--resume {id}")
        .api_key("QODER_PERSONAL_ACCESS_TOKEN", "qoder")
        .docs("https://docs.qoder.com/cli/overview")
        .done(),
    agent("qoder_cn", "qoder-cn", "Qoder CLI China", "Qoder", "qoderclicn")
        .trust(TrustPreset::QoderCn)
        .aliases(&["qodercn"])
        .prompt_flag("--prompt-interactive")
        .bypass(&["--dangerously-skip-permissions"])
        .resume("--resume {id}")
        .install("curl -fsSL https://qoder.com.cn/install | bash")
        .install_windows("https://qoder.com.cn/install.ps1")
        .docs("https://docs.qoder.cn/cli/overview")
        .lists_models(&["--list-models"], Reply::NameThenId)
        .done(),
    agent("zcode", "zcode", "ZCode", "Z.ai", "zcode").bypass(&["--mode", "yolo"]).resume("--resume {id}").docs("https://zcode.z.ai/en/docs").done(),
    agent("codebuddy", "codebuddy", "CodeBuddy", "Tencent", "codebuddy")
        .aliases(&["cbc"])
        .prompt_arg(false)
        .bypass(&["--dangerously-skip-permissions"])
        .model_flag("--model")
        .effort("--effort", "max")
        .resume("--resume {id}")
        .install("npm install -g @tencent-ai/codebuddy-code")
        .api_key("CODEBUDDY_API_KEY", "codebuddy")
        .docs("https://www.codebuddy.ai/cli")
        .models(&[("default-model", "Default"), ("fast-model", "Fast"), ("balanced-model", "Balanced"), ("primary-model", "Primary"), ("deep-model", "Deep")])
        .done(),
    agent("codebuff", "codebuff", "Codebuff", "Codebuff", "codebuff").docs("https://www.codebuff.com/docs/help/quick-start").done(),
    agent("freebuff", "freebuff", "Freebuff", "Freebuff", "freebuff").docs("https://freebuff.com/cli").done(),
    // Its first-run trust question is skipped with `--trust`.
    agent("command_code", "command-code", "Command Code", "Command Code", "command-code").start_args(&["--trust"]).prompt_arg(false).bypass(&["--yolo"]).docs("https://commandcode.ai/docs/quickstart").done(),
    // Pi resumes from a transcript path rather than an id.
    agent("pi", "pi", "Pi", "Pi", "pi")
        .prompt_arg(false)
        .model_flag("--model")
        .effort("--thinking", "max")
        .resume("--session {id}")
        .docs("https://pi.dev")
        .lists_models(&["--list-models"], Reply::Table)
        .done(),
    agent("omp", "omp", "OMP", "OMP", "omp")
        .prompt_arg(false)
        .model_flag("--model")
        .effort("--thinking", "max")
        // No resume: it needs profile-specific transcript arguments.
        .docs("https://omp.sh")
        .lists_models(&["models", "--json"], Reply::OmpJson)
        .done(),
    // Resumes from a transcript path.
    agent("prime_agent", "prime-agent", "Prime Agent", "Prime Intellect", "prime-agent").prompt_arg(true).resume("--resume {id}").docs("https://github.com/PrimeIntellect-ai/prime-agent").done(),
    agent("ante", "ante", "Ante", "Antigma Labs", "ante").bypass(&["--yolo"]).docs("https://github.com/AntigmaLabs/ante-preview").done(),
    agent("autohand", "autohand", "Autohand Code", "Autohand", "autohand").bypass(&["--unrestricted"]).docs("https://github.com/autohandai/code-cli").done(),
    agent("minimax_code", "minimax-code", "MiniMax Code", "MiniMax", "mcode").prompt_arg(true).docs("https://agent.minimax.io/download").done(),
    agent("muse", "muse", "Muse Code", "Meta", "muse")
        .start_args(&["--trust-workspace"])
        .bypass(&["--yolo"])
        .model_flag("--model")
        .effort("--reasoning-effort", "max")
        .resume("resume {id}")
        .docs("https://dev.meta.ai/docs/muse-code")
        // Documented for macOS and Linux.
        .unix_only()
        .done(),
    agent("hermes", "hermes", "Hermes", "Nous Research", "hermes")
        .start_args(&["chat", "--tui"])
        .prompt(PromptMode::Joined("--query="))
        .bypass(&["--yolo"])
        .resume("--resume {id}")
        .install("curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash")
        .docs("https://hermes-agent.nousresearch.com/docs/")
        .done(),
    // Rovo Dev runs as `acli rovodev run`.
    agent("rovo_dev", "rovo", "Rovo Dev", "Atlassian", "acli")
        .start_args(&["rovodev", "run"])
        .bypass(&["--yolo"])
        .docs("https://support.atlassian.com/rovo/docs/install-and-run-rovo-dev-cli-on-your-device/")
        .done(),
    agent("openclaw", "openclaw", "OpenClaw", "OpenClaw", "openclaw").start_args(&["tui"]).prompt_flag("--message").docs("https://github.com/openclaw/openclaw").done(),
    // `traecli` is TRAE CN's own name; another project installs `trae-cli`.
    agent("trae", "trae", "Trae", "Trae", "traecli").prompt_arg(true).bypass(&["--yolo"]).docs("https://docs.trae.cn/cli_get-started-with-trae-cli").done(),
    agent("mimo_code", "mimo-code", "MiMo Code", "Xiaomi", "mimo")
        .prompt_flag("--prompt")
        .resume("--session {id}")
        .install("curl -fsSL https://mimo.xiaomi.com/install | bash")
        .install_windows("https://mimo.xiaomi.com/install.ps1")
        .docs("https://mimo.xiaomi.com/coder")
        .lists_models(&["models", "--verbose"], Reply::IdThenJson)
        .done(),
    agent("openclaude", "openclaude", "OpenClaude", "OpenClaude", "openclaude").prompt_arg(false).bypass(&["--dangerously-skip-permissions"]).docs("https://openclaude.gitlawb.com/").done(),
    agent("jcode", "jcode", "Jcode", "Jcode", "jcode")
        .model_flag("--model")
        .resume("--resume {id}")
        .docs("https://github.com/1jehuang/jcode")
        .lists_models(&["--no-update", "--quiet", "model", "list"], Reply::IdPerLine)
        .done(),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deep_agents_support_headless_runs() {
        assert_eq!(AGENTS[..3].iter().map(|a| a.id).collect::<Vec<_>>(), ["claude_code", "codex", "antigravity"]);
        let deep = AGENTS.iter().filter(|a| a.level == Level::Deep).map(|a| a.id).collect::<Vec<_>>();
        assert_eq!(deep, ["claude_code", "codex", "ollama"]);
    }

    #[test]
    fn every_entry_is_complete() {
        for a in AGENTS {
            assert!(a.homepage.starts_with("https://"), "{}", a.id);
            assert!(!a.catalog_id.is_empty() && !a.vendor.is_empty(), "{}", a.id);
            if let Some(r) = a.resume {
                assert!(r.contains("{id}"), "{}", a.id);
            }
            assert_eq!(a.key_env.is_some(), a.key_slot.is_some(), "{}", a.id);
        }
    }
}
