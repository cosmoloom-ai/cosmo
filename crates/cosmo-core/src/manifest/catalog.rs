//! The built-in rule library and the presets that switch rules on.
//!
//! General groups (architecture, SOLID, simplicity, quality, IEEE standards)
//! are offered in every manifest. Domain groups (mobile, embedded, FPGA, HLS, ML)
//! only appear where a preset that uses them is chosen, so a web manifest is
//! never cluttered with firmware or RTL rules.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Group {
    Architecture,
    Solid,
    Simplicity,
    Quality,
    Standards,
    Mobile,
    Embedded,
    Fpga,
    Hls,
    Ml,
}

impl Group {
    pub const ALL: [Group; 10] = [
        Group::Architecture,
        Group::Solid,
        Group::Simplicity,
        Group::Quality,
        Group::Mobile,
        Group::Embedded,
        Group::Fpga,
        Group::Hls,
        Group::Ml,
        Group::Standards,
    ];

    pub fn key(self) -> &'static str {
        match self {
            Group::Architecture => "rules.cat.architecture",
            Group::Solid => "rules.cat.solid",
            Group::Simplicity => "rules.cat.simplicity",
            Group::Quality => "rules.cat.quality",
            Group::Standards => "rules.cat.standards",
            Group::Mobile => "rules.cat.mobile",
            Group::Embedded => "rules.cat.embedded",
            Group::Fpga => "rules.cat.fpga",
            Group::Hls => "rules.cat.hls",
            Group::Ml => "rules.cat.ml",
        }
    }

    /// The presets that carry a domain group; `None` = a general group.
    pub fn presets(self) -> Option<&'static [Preset]> {
        match self {
            Group::Mobile => Some(&[Preset::Mobile]),
            Group::Embedded => Some(&[Preset::Embedded]),
            Group::Fpga | Group::Hls => Some(&[Preset::Fpga]),
            Group::Ml => Some(&[Preset::Ml]),
            _ => None,
        }
    }

    /// Is this group offered for these presets?
    pub fn offered(self, presets: &[Preset]) -> bool {
        self.presets().is_none_or(|ps| ps.iter().any(|p| presets.contains(p)))
    }
}

/// How firmly agents follow a rule. Cosmo does not block anything: the
/// level only tells agents how much room they have.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    /// Always follow; ask the user before deviating.
    Required,
    /// Follow by default; a task may give a reason to deviate.
    #[default]
    Recommended,
}

/// The stricter of two levels.
pub fn stricter(a: Level, b: Level) -> Level {
    a.min(b)
}

/// A rule from the built-in library.
pub struct Rule {
    pub code: &'static str,
    pub group: Group,
    pub title: &'static str,
    pub summary: &'static str,
    pub instructions: &'static str,
    /// Level when a preset turns the rule on without its own choice.
    pub level: Level,
}

use Level::{Recommended as Rec, Required as Req};

const fn rule(code: &'static str, group: Group, title: &'static str, summary: &'static str, instructions: &'static str, level: Level) -> Rule {
    Rule { code, group, title, summary, instructions, level }
}

pub const RULES: &[Rule] = &[
    // ---- architecture
    rule("P-HEX", Group::Architecture, "Clean Architecture", "Layers depend only in the allowed direction; domain code imports no framework, ORM or SDK.", "Keep dependencies pointing inward: a layer imports only the layers it may depend on; domain code never imports frameworks, ORMs or SDKs. Talk to them through ports implemented in the outer layer.", Req),
    rule("P-ACYCLIC", Group::Architecture, "No circular dependencies", "Modules and packages never import each other in a cycle.", "Before adding an import, check the reverse edge does not exist. Break a cycle by extracting the shared part or inverting the dependency.", Req),
    rule("P-API-VER", Group::Architecture, "Stable API contract", "A published API contract does not break without the user's approval; changes within a version are additive.", "Never remove or rename public endpoints, fields or functions within a version. Add new ones and deprecate old ones; a breaking change needs a new version and the user's approval.", Req),
    rule("P-DDD", Group::Architecture, "Domain-Driven Design", "Ubiquitous language, explicit bounded contexts, one aggregate per transaction.", "Name code after the domain terms of the requirements, keep each bounded context in its own module and change one aggregate per transaction.", Rec),
    // ---- SOLID
    rule("P-SRP", Group::Solid, "Single Responsibility", "Every module or class has one reason to change.", "Give each module or class one responsibility; split code that mixes I/O, business rules and persistence.", Rec),
    rule("P-OCP", Group::Solid, "Open/Closed", "Behaviour is extended without editing stable code.", "Add behaviour through new implementations, strategies or lookup tables instead of growing switch chains in stable code.", Rec),
    rule("P-LSP", Group::Solid, "Liskov Substitution", "Subtypes honour the contract of their base type.", "An implementation accepts everything the contract accepts and promises everything it promises: no \"not supported\" overrides, narrower inputs or wider errors.", Rec),
    rule("P-ISP", Group::Solid, "Interface Segregation", "Clients depend only on the methods they use.", "Prefer several small, role-based traits or interfaces over one large one.", Rec),
    rule("P-DIP", Group::Solid, "Dependency Inversion", "Business rules depend on abstractions; details implement them.", "Business logic depends on interfaces it owns; databases, HTTP clients and SDKs implement them outside and are passed in.", Req),
    // ---- simplicity
    rule("P-DRY", Group::Simplicity, "Don't Repeat Yourself", "Every piece of knowledge has one authoritative place.", "Reuse the existing rule, validation or constant instead of copying it. Do not merge code that only looks alike.", Rec),
    rule("P-KISS", Group::Simplicity, "Keep It Simple", "No abstraction bigger than the need; short, plain functions.", "Write the simplest code that meets the requirement; keep functions short and nesting shallow.", Rec),
    rule("P-YAGNI", Group::Simplicity, "You Aren't Gonna Need It", "No features, switches or layers that no requirement asks for.", "Build only what the task asks for. Leave a note instead of speculative options, layers or frameworks.", Rec),
    // ---- quality
    rule("P-TDD", Group::Quality, "Tests for critical code", "Core logic is test-driven: business rules, data integrity, security and money paths, public APIs and contracts, complex algorithms, and one regression test per fixed bug.", "For the critical parts listed here, write the failing test first, then the code. Do not add tests for glue code, UI layout, simple accessors or trivial changes. Never delete or weaken a test to make a build pass.", Rec),
    rule("P-CLEAN-CODE", Group::Quality, "Clean Code", "Meaningful names, small functions, explicit error handling, no dead code.", "Use intention-revealing names, handle errors explicitly, never swallow them, and remove dead or commented-out code.", Rec),
    // ---- IEEE standards
    rule("P-IEEE-29148", Group::Standards, "IEEE 29148 requirements", "Requirements are unambiguous, verifiable and traceable to tasks.", "Write requirements as \"The system shall …\", each with an id, priority and acceptance criteria, and link tasks to requirement ids.", Rec),
    rule("P-IEEE-1016", Group::Standards, "IEEE 1016 design description", "Design decisions are recorded with context, views and rationale.", "Record architecture decisions in docs/ with context, decision, alternatives and consequences; keep the diagrams current when the design changes.", Rec),
    rule("P-IEEE-29119", Group::Standards, "IEEE 29119 testing", "The test approach is documented and the critical tests trace to requirements.", "Keep a short test plan; map each critical test to the requirement it verifies and report results in the task.", Rec),
    rule("P-IEEE-730", Group::Standards, "IEEE 730 quality assurance", "Reviews and checks are defined and followed.", "Have every change reviewed and run lint and the existing tests before it is merged; note the outcome in the task.", Rec),
    // ---- mobile apps: Apple HIG, Material Design, WCAG 2.2 / EN 301 549, OWASP MASVS, App Store Review Guidelines, Google Play policies
    rule("P-MOB-GUIDELINES", Group::Mobile, "Platform design guidelines", "Screens follow Apple's Human Interface Guidelines on iOS and Material Design on Android.", "Design and build every screen to the platform's guidelines (Apple HIG on iOS, Material Design on Android): native navigation patterns, system controls and gestures, safe areas, light and dark appearance. Do not ship a web page in an app frame.", Req),
    rule("P-MOB-A11Y", Group::Mobile, "Accessible touch UI", "Touch targets of at least 44×44 pt / 48×48 dp, dynamic type, VoiceOver and TalkBack labels, WCAG 2.2 AA contrast.", "Give every control a touch target of at least 44×44 pt (iOS) or 48×48 dp (Android), an accessibility label for VoiceOver and TalkBack, and support dynamic type / font scaling without clipping; keep WCAG 2.2 AA contrast. Never rely on hover.", Req),
    rule("P-MOB-SCREENS", Group::Mobile, "Every screen size", "Layouts adapt to small and large phones, tablets, both orientations and split view.", "Build layouts that adapt from small phones to tablets, in portrait and landscape and in split view; keep primary actions within thumb reach and respect notches and system bars.", Rec),
    rule("P-MOB-OFFLINE", Group::Mobile, "Offline-first", "The app stays usable without a network: local data, queued changes, clear sync state.", "Keep the data a user needs on the device, queue changes made offline and sync them when the network returns with a stated conflict rule; show the sync state instead of failing silently or blocking the screen.", Rec),
    rule("P-MOB-PRIVACY", Group::Mobile, "Privacy and permissions", "Permissions asked in context and only when needed; privacy manifest and data-safety labels kept true; no tracking without consent.", "Ask for a permission only when the feature needs it, explain why first, and keep working when it is denied. Keep the iOS privacy manifest and the Play data-safety form true to what the code collects; no tracking without consent (App Tracking Transparency, GDPR/KVKK).", Req),
    rule("P-MOB-SECURE", Group::Mobile, "Secure storage and transport", "Secrets in Keychain / Keystore, TLS everywhere, no secrets in the app binary (OWASP MASVS).", "Store tokens and keys only in the Keychain or Android Keystore, use TLS for every request, never embed API secrets in the app (it can be unpacked), and follow OWASP MASVS for storage, network and authentication.", Req),
    rule("P-MOB-PERF", Group::Mobile, "Fast, frugal apps", "Fast cold start, no I/O on the main thread, care for battery, memory and data use.", "Keep the main thread free of network, disk and heavy work; aim for a cold start under two seconds; batch background work and network calls to spare battery and data; release memory when the app goes to the background.", Rec),
    rule("P-MOB-COMPAT", Group::Mobile, "Old app versions keep working", "Installed versions stay in use for months: the backend stays compatible and can ask for an update.", "Assume older app versions stay installed: keep the API backward-compatible for them, version every request, and provide a minimum-version check that asks users to update instead of breaking.", Req),
    rule("P-MOB-STORE", Group::Mobile, "Store-ready releases", "Builds follow the App Store Review Guidelines and Google Play policies; signed, versioned, rolled out in stages.", "Keep builds within the App Store Review Guidelines and Google Play policies, sign them with keys kept outside the repository, raise the version and build number every release and roll out in stages with crash reporting on.", Rec),
    // ---- embedded / IoT: NASA/JPL Power of Ten, MISRA C, CERT C, Barr Group, IEC 61508, ETSI EN 303 645
    rule("P-EMB-MEM", Group::Embedded, "No dynamic memory after start-up", "Memory is allocated statically or once at initialisation; buffers have fixed, checked bounds.", "Do not allocate on a heap after initialisation; use static or pool buffers with fixed sizes and check every index and length.", Req),
    rule("P-EMB-BOUNDED", Group::Embedded, "Bounded loops, no recursion", "Every loop has a provable upper bound and no function calls itself.", "Give every loop a fixed upper bound (retries and polling too) and never use recursion, so stack use and worst-case timing stay predictable.", Req),
    rule("P-EMB-ISR", Group::Embedded, "Short, safe interrupt handlers", "Interrupt handlers only record and signal; shared data is atomic or guarded.", "Keep interrupt handlers short: no blocking, allocation, logging or floating point. Share data through atomics, queues or short critical sections.", Req),
    rule("P-EMB-HAL", Group::Embedded, "Hardware behind a HAL", "Registers and peripherals are touched only in the HAL or driver layer.", "Access registers and peripherals only in the HAL or driver layer, so application logic builds and runs its tests on the host.", Rec),
    rule("P-EMB-SAFE-SUBSET", Group::Embedded, "Safe language subset", "Fixed-width types, every return value checked, no undefined behaviour (MISRA C/C++, CERT C).", "Follow MISRA C/C++ and CERT C: fixed-width integer types, check every return value, no implicit narrowing casts, no undefined or implementation-defined behaviour.", Req),
    rule("P-EMB-WARN", Group::Embedded, "Zero warnings", "The strictest compiler warnings and a static analyser stay at zero.", "Build with the strictest warning level and the static analyser; fix the cause of a warning instead of silencing it.", Req),
    rule("P-EMB-FAILSAFE", Group::Embedded, "Defined safe state", "Watchdog, fault handlers and assertions lead to a defined safe state; failures are recorded.", "Every fault (assertion, hard fault, watchdog, brown-out) reaches a defined safe state and records its cause; never hide a failure in a silent reset loop.", Req),
    rule("P-EMB-BUDGET", Group::Embedded, "Memory and timing budgets", "Flash, RAM, stack and timing budgets are written down and changes report their effect.", "Stay within the recorded flash, RAM, stack and timing budgets and report how a change affects them.", Rec),
    rule("P-EMB-UPDATE", Group::Embedded, "Secure firmware and updates", "Updates are signed, verified and rollback-safe; no hard-coded secrets; debug ports locked in production.", "Sign and verify firmware updates before boot and keep them rollback-safe; never hard-code secrets or keys; lock JTAG/SWD in production builds.", Req),
    // ---- FPGA / RTL: IEEE 1800, IEEE 1076, DO-254, AMD UG949, Intel HDL coding styles
    rule("P-FPGA-SYNC", Group::Fpga, "Synchronous design", "One active clock edge per domain; clock enables instead of gated clocks; no combinational loops or latches.", "Write fully synchronous RTL: one active clock edge per domain, clock enables instead of gated or logic-derived clocks, no combinational loops and no inferred latches.", Req),
    rule("P-FPGA-CDC", Group::Fpga, "Safe clock-domain crossings", "Every crossing goes through a proven synchroniser and is documented.", "Cross clock domains only through a proven synchroniser: 2-FF for single bits, handshake or async FIFO with Gray-coded pointers for buses. Document every crossing and keep CDC analysis clean.", Req),
    rule("P-FPGA-RESET", Group::Fpga, "Documented reset strategy", "One reset strategy per clock domain: asynchronous assert, synchronous de-assert.", "Use one documented reset strategy per clock domain; do not rely on power-up register values unless the device guarantees them and the design says so.", Req),
    rule("P-FPGA-TIMING", Group::Fpga, "Complete timing constraints", "Clocks, I/O delays and justified exceptions are constrained; positive slack in every corner.", "Keep timing constraints complete (clocks, generated clocks, I/O delays); justify every false or multicycle path in a comment and close timing with positive slack.", Req),
    rule("P-FPGA-VERIFY", Group::Fpga, "Self-checking verification", "Every module has a self-checking testbench; the regression passes before synthesis.", "Give every module a self-checking testbench (assertions, coverage, UVM or cocotb) and run the simulation regression green before synthesis; never verify only by looking at waveforms.", Req),
    rule("P-FPGA-SYNTH", Group::Fpga, "Synthesisable, portable RTL", "Simulation-only constructs stay in testbenches; no critical synthesis warnings.", "Keep simulation-only constructs in testbenches and fix every critical synthesis or implementation warning; review the rest.", Req),
    rule("P-FPGA-FSM", Group::Fpga, "Explicit, safe state machines", "Enumerated states, a default branch to a safe state, recovery from illegal states.", "Code state machines with enumerated states and a default branch to a safe state; use safe encoding where single-event upsets matter.", Rec),
    rule("P-FPGA-IP", Group::Fpga, "Wrapped IP, standard interfaces", "Vendor IP sits behind wrappers; blocks talk over AXI, Avalon or Wishbone.", "Instantiate vendor primitives and IP only inside wrappers; connect blocks through standard interfaces and document handshake, widths and latency.", Rec),
    rule("P-FPGA-BUDGET", Group::Fpga, "Resource and power budgets", "LUT, FF, BRAM, DSP, I/O and power budgets are recorded; changes report their effect.", "Stay within the recorded resource and power budgets and report how a change affects utilisation and worst slack.", Rec),
    rule("P-FPGA-BITSTREAM", Group::Fpga, "Protected bitstreams", "Production bitstreams are encrypted and authenticated; keys never enter the repository.", "Encrypt and authenticate production bitstreams, lock JTAG and readback in production, and never commit keys.", Req),
    // ---- HLS: Vitis HLS, Intel HLS / oneAPI, Catapult
    rule("P-HLS-CSIM", Group::Hls, "C simulation and co-simulation", "A C/C++ testbench passes C simulation and C/RTL co-simulation before export.", "Keep a self-checking C/C++ testbench for every HLS kernel; it passes C simulation and, unchanged, C/RTL co-simulation before the IP is exported.", Req),
    rule("P-HLS-SUBSET", Group::Hls, "Synthesisable C/C++ subset", "No dynamic memory, recursion or system calls; bounded loops; exact bit-width types.", "In HLS code use no dynamic memory, recursion or system calls; give loops static bounds and arrays fixed sizes; use ap_int/ap_fixed or ac_int/ac_fixed for exact widths.", Req),
    rule("P-HLS-PRAGMA", Group::Hls, "Deliberate HLS directives", "Pipelining, unrolling and partitioning directives state their target and reason.", "Write pipeline, unroll, partition and dataflow directives with their II or latency target and reason; check the HLS report after each change.", Rec),
    rule("P-HLS-INTERFACE", Group::Hls, "Explicit top-level interfaces", "Top-level ports declare their protocol and widths.", "Declare every top-level HLS port interface explicitly (AXI4-Lite, AXI4 master, AXI4-Stream) and document widths, protocol and depth.", Req),
    // ---- AI / ML: Rules of ML, ML Test Score, Model Cards, Datasheets for Datasets, EU AI Act
    rule("P-ML-REPRO", Group::Ml, "Reproducible training", "Seeds and deterministic flags set, dependencies pinned, data version and commit recorded.", "Set seeds and deterministic flags, pin dependencies, and record environment, data version and code commit with every trained model.", Req),
    rule("P-ML-SPLIT", Group::Ml, "No data leakage", "Split before fitting; preprocessing fitted on training data only; the test set used once.", "Split train/validation/test before fitting anything; fit scalers and encoders on training data only; use group- or time-aware splits for related rows and use the test set once.", Req),
    rule("P-ML-EVAL", Group::Ml, "Honest evaluation", "Metrics and a baseline chosen before training; results with variance; per-slice metrics where people are affected.", "Choose metrics and a baseline before training; report variance or confidence intervals, and per-slice and fairness metrics wherever the model affects people.", Req),
    rule("P-ML-PIPELINE", Group::Ml, "One preprocessing pipeline", "Preprocessing lives in one object shared by training and serving.", "Keep preprocessing in one object used by training and serving (scikit-learn Pipeline, Keras preprocessing layers, a torch transform module); no training/serving skew.", Rec),
    rule("P-ML-TRACK", Group::Ml, "Tracked experiments", "Every experiment records parameters, metrics, artefacts, data version and commit.", "Track every experiment in the project's tracker (MLflow, Weights & Biases, TensorBoard); no results that live only in a notebook.", Rec),
    rule("P-ML-SERIAL", Group::Ml, "Safe model files", "Untrusted pickle or joblib files are never loaded; safe formats are preferred and checksummed.", "Never load untrusted pickle, joblib or torch.load(weights_only=False); prefer safetensors, ONNX or SavedModel and verify checksums.", Req),
    rule("P-ML-DEVICE", Group::Ml, "Device-agnostic code", "Code runs on CPU, CUDA or MPS; batch size and precision are configurable.", "Choose the device at run time, make batch size and precision configurable, and state memory and time budgets for training and inference.", Rec),
    rule("P-ML-NOTEBOOK", Group::Ml, "Notebooks for exploration", "Production code lives in modules; notebooks are committed without outputs or secrets.", "Use notebooks only for exploration; move reusable code into modules and commit notebooks without outputs, credentials or personal data.", Rec),
    rule("P-ML-CARD", Group::Ml, "Model card and datasheet", "Each model has a model card and each dataset a datasheet.", "Keep a model card per model and a datasheet per dataset (intended use, limits, training data, metrics, known biases) and update them when either changes.", Rec),
    rule("P-ML-DATA-RIGHTS", Group::Ml, "Data and model rights", "Licences checked; personal data minimised and kept out of artefacts and logs.", "Check the licence of every dataset and pretrained model, keep personal data out of artefacts and logs (GDPR/KVKK) and record the EU AI Act risk class.", Req),
];

pub fn rule_by_code(code: &str) -> Option<&'static Rule> {
    RULES.iter().find(|r| r.code == code)
}

/// Old rule codes and the codes that replaced them.
pub const RENAMED: &[(&str, &str)] = &[("P-STATIC-MEM", "P-EMB-MEM"), ("P-CDC", "P-FPGA-CDC"), ("P-REPRO", "P-ML-REPRO")];

/// The kind of project a manifest's rules are chosen for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Preset {
    #[serde(alias = "web_saas")]
    Web,
    Mobile,
    Desktop,
    Library,
    Cli,
    Embedded,
    Fpga,
    Ml,
}

impl Preset {
    pub const ALL: [Preset; 8] = [Preset::Web, Preset::Mobile, Preset::Desktop, Preset::Library, Preset::Cli, Preset::Embedded, Preset::Fpga, Preset::Ml];

    pub fn key(self) -> &'static str {
        match self {
            Preset::Web => "preset.web",
            Preset::Mobile => "preset.mobile",
            Preset::Desktop => "preset.desktop",
            Preset::Library => "preset.library",
            Preset::Cli => "preset.cli",
            Preset::Embedded => "preset.embedded",
            Preset::Fpga => "preset.fpga",
            Preset::Ml => "preset.ml",
        }
    }

    /// Rules this preset switches on, with the level where it differs from the rule's own.
    fn spec(self) -> (&'static [&'static str], &'static [(&'static str, Level)]) {
        match self {
            Preset::Web => (
                &["P-HEX", "P-ACYCLIC", "P-API-VER", "P-DDD", "P-SRP", "P-OCP", "P-LSP", "P-ISP", "P-DIP", "P-DRY", "P-KISS", "P-YAGNI", "P-TDD", "P-CLEAN-CODE"],
                &[],
            ),
            Preset::Mobile => (
                &[
                    "P-HEX", "P-ACYCLIC", "P-API-VER", "P-SRP", "P-OCP", "P-LSP", "P-ISP", "P-DIP", "P-DRY", "P-KISS", "P-YAGNI", "P-TDD", "P-CLEAN-CODE",
                    "P-MOB-GUIDELINES", "P-MOB-A11Y", "P-MOB-SCREENS", "P-MOB-OFFLINE", "P-MOB-PRIVACY", "P-MOB-SECURE", "P-MOB-PERF", "P-MOB-COMPAT", "P-MOB-STORE",
                ],
                &[("P-HEX", Rec)],
            ),
            Preset::Desktop => (
                &["P-HEX", "P-ACYCLIC", "P-SRP", "P-OCP", "P-LSP", "P-ISP", "P-DIP", "P-DRY", "P-KISS", "P-YAGNI", "P-CLEAN-CODE"],
                &[("P-HEX", Rec)],
            ),
            Preset::Library => (
                &["P-ACYCLIC", "P-API-VER", "P-SRP", "P-OCP", "P-LSP", "P-ISP", "P-DIP", "P-DRY", "P-KISS", "P-YAGNI", "P-TDD", "P-CLEAN-CODE"],
                &[("P-TDD", Req), ("P-YAGNI", Req)],
            ),
            Preset::Cli => (&["P-ACYCLIC", "P-SRP", "P-DIP", "P-DRY", "P-KISS", "P-YAGNI", "P-TDD", "P-CLEAN-CODE"], &[("P-KISS", Req)]),
            Preset::Embedded => (
                &[
                    "P-ACYCLIC", "P-SRP", "P-DIP", "P-DRY", "P-KISS", "P-YAGNI", "P-TDD", "P-CLEAN-CODE", "P-EMB-MEM", "P-EMB-BOUNDED", "P-EMB-ISR", "P-EMB-HAL",
                    "P-EMB-SAFE-SUBSET", "P-EMB-WARN", "P-EMB-FAILSAFE", "P-EMB-BUDGET", "P-EMB-UPDATE",
                ],
                &[("P-KISS", Req)],
            ),
            Preset::Fpga => (
                &[
                    "P-SRP", "P-DRY", "P-KISS", "P-YAGNI", "P-TDD", "P-CLEAN-CODE", "P-FPGA-SYNC", "P-FPGA-CDC", "P-FPGA-RESET", "P-FPGA-TIMING", "P-FPGA-VERIFY",
                    "P-FPGA-SYNTH", "P-FPGA-FSM", "P-FPGA-IP", "P-FPGA-BUDGET", "P-FPGA-BITSTREAM", "P-HLS-CSIM", "P-HLS-SUBSET", "P-HLS-PRAGMA", "P-HLS-INTERFACE",
                ],
                &[],
            ),
            Preset::Ml => (
                &[
                    "P-ACYCLIC", "P-SRP", "P-DRY", "P-KISS", "P-YAGNI", "P-TDD", "P-CLEAN-CODE", "P-ML-REPRO", "P-ML-SPLIT", "P-ML-EVAL", "P-ML-PIPELINE", "P-ML-TRACK",
                    "P-ML-SERIAL", "P-ML-DEVICE", "P-ML-NOTEBOOK", "P-ML-CARD", "P-ML-DATA-RIGHTS",
                ],
                &[],
            ),
        }
    }

    /// Does this preset switch the rule on?
    pub fn activates(self, code: &str) -> bool {
        self.spec().0.contains(&code)
    }

    /// The level this preset gives a rule.
    pub fn level_of(self, rule: &Rule) -> Level {
        self.spec().1.iter().find(|(c, _)| *c == rule.code).map(|(_, l)| *l).unwrap_or(rule.level)
    }
}

/// The rules offered for these presets (general groups plus the domain
/// groups of these presets), in library order.
pub fn library_for(presets: &[Preset]) -> impl Iterator<Item = &'static Rule> + '_ {
    RULES.iter().filter(move |r| r.group.offered(presets))
}
