# Software design principles (reference)

A checklist for designing and reviewing Cosmo workspaces. Each entry: what it means, the
signal that it is violated (what to look for in diagrams or code), and the usual fix.
Principles are trade-offs, not laws: apply them where they pay for themselves and record
deliberate exceptions in `docs/design-principles.md` or an ADR.

Ids (`P-…`) are stable so documents and findings can cite them.

## Code-level principles

| id | principle | violated when | usual fix |
|---|---|---|---|
| P-SRP | **Single responsibility** (S of SOLID): one reason to change per module/class | a class mixes HTTP, business rules and SQL; a `utils` file with unrelated helpers; classes > ~300 lines | split by responsibility / actor |
| P-OCP | **Open/closed**: extend behaviour without editing stable code | growing `switch`/`if` chains on a type code across files | polymorphism, strategy, lookup table |
| P-LSP | **Liskov substitution**: subtypes honour the base contract | overrides that throw "not supported", narrow inputs or widen errors | change the hierarchy, prefer composition |
| P-ISP | **Interface segregation**: clients depend only on what they use | fat interfaces with methods most implementers stub | split role interfaces |
| P-DIP | **Dependency inversion**: policy depends on abstractions, details implement them | domain code imports the ORM, HTTP client or SDK directly | ports (interfaces) in the domain, adapters outside |
| P-DRY | **Don't repeat yourself** — one authoritative place for each piece of *knowledge* | the same rule/validation/constant copied in several places that must change together | extract; but do not merge code that only looks alike (accidental duplication) |
| P-KISS | **Keep it simple** | abstractions without a second use, generic frameworks for one case, clever code | the simplest thing that meets the requirement |
| P-YAGNI | **You aren't gonna need it** | features, config switches or layers for hypothetical futures no requirement asks for | delete; add when a requirement appears |
| P-SOC | **Separation of concerns** | UI components that call the database; business logic in controllers or SQL triggers | layers / modules per concern |
| P-COH | **High cohesion, low coupling** | modules that change together live apart; cyclic dependencies; one change touches many packages | regroup by feature; break cycles with interfaces or events |
| P-LOD | **Law of Demeter** (talk to friends only) | chains like `order.customer.address.city.name` across layers | tell-don't-ask; expose intent methods |
| P-COMP | **Composition over inheritance** | deep hierarchies (> 2 levels) to share code; base classes with flags | compose small collaborators, delegation |
| P-IMM | **Immutability and pure functions where cheap** | shared mutable state across threads/requests, hidden side effects | value objects, pure domain functions |

## Architecture

| id | principle | look for |
|---|---|---|
| P-LAYER | **Layered architecture**: presentation → application → domain → infrastructure, dependencies point inward/downward only | upward or skipping dependencies in `uml-component` diagrams or imports |
| P-HEX | **Hexagonal / ports & adapters, clean architecture**: the domain has no framework imports; adapters (HTTP, DB, queue, PSP) plug into ports | domain packages importing frameworks; tests that need a DB to test rules |
| P-ACYCLIC | **Acyclic dependencies**: modules, packages and files never import each other in a cycle (checkable: `no-cycles`) | import cycles between packages or files; "utils" importing the feature that imports it |
| P-MODMONO | **Modular monolith first**; split into services only for independent scaling, deployment or team ownership an NFR demands | microservices sharing one database; chatty synchronous calls between services |
| P-DDD | **Domain-driven design**: ubiquitous language (same names in requirements, diagrams, code), bounded contexts with explicit boundaries, aggregates as consistency boundaries (one transaction per aggregate, reference others by id), domain events between contexts | the same word meaning two things; one "God" model shared by all modules; transactions spanning aggregates |
| P-12F | **Twelve-factor app**: config in environment, backing services as attached resources, stateless processes, logs as event streams, dev/prod parity, disposability | secrets/config in code, local file state, sticky sessions |
| P-EDA | **Events and async** where work can be decoupled; outbox pattern for reliable publishing; idempotent consumers | dual writes (DB + queue without outbox); consumers that break on redelivery |

## Patterns (use by name when they fit)

- **GoF:** Strategy, Factory/Abstract Factory, Builder, Adapter, Facade, Decorator,
  Observer, Command, State (for `uml-state` lifecycles), Template Method, Composite.
- **Enterprise:** Repository, Unit of Work, Service Layer, Domain Model vs Transaction
  Script, DTO/mapper, Specification, CQRS (only when reads and writes truly diverge),
  Outbox, Saga/process manager, Circuit Breaker, Retry with backoff + jitter, Bulkhead,
  Cache-aside, API Gateway / BFF, Anti-corruption layer (around legacy or external
  systems), Strangler Fig (migrations).
- Name the pattern in diagrams with `data.stereotype` ("repository", "facade").
- A pattern without a problem it solves is P-KISS/P-YAGNI violation.

## APIs

| id | principle | details |
|---|---|---|
| P-API-REST | **Resource-oriented REST** (or a deliberate RPC/GraphQL choice in an ADR) | nouns in paths, correct methods and status codes, consistent error body (RFC 9457 problem+json), pagination, filtering |
| P-API-VER | **Versioning and compatibility** | additive changes only within a version; `/v1` or header versioning; deprecation policy; OpenAPI as the contract |
| P-API-IDEM | **Idempotency** | `Idempotency-Key` on unsafe retries (payments, orders); PUT/DELETE idempotent; consumers deduplicate |
| P-API-VAL | **Validate at the boundary** | schema validation of every input; never trust client-side checks |

## Reliability and operations

| id | principle | details |
|---|---|---|
| P-ERR | **Error handling**: fail fast, never swallow errors, typed/domain errors, map to user-safe messages; timeouts on every remote call | empty `catch`, generic 500s, missing timeouts |
| P-OBS | **Observability**: structured logs with correlation/trace id, RED/USE metrics, distributed tracing (OpenTelemetry), health/readiness endpoints, alerts tied to SLOs | `console.log` debugging, no request id, no SLO in NFRs |
| P-PERF | **Performance and scalability basics**: measure before optimising, avoid N+1 queries, index for the real queries, cache with an invalidation story, paginate, back-pressure, horizontal scaling of stateless parts | unbounded queries, per-row remote calls in loops |

## Security by design

| id | principle | details |
|---|---|---|
| P-SEC-LP | **Least privilege** | narrow DB roles, scoped tokens, minimal CI permissions, no admin defaults |
| P-SEC-DID | **Defense in depth** | validation + parameterised queries + WAF + monitoring, not one wall |
| P-SEC-DEF | **Secure defaults, fail closed** | deny by default; errors do not grant access |
| P-SEC-SECRETS | **Secrets never in code or logs** | secret store, rotation, masking |
| P-SEC-PRIV | **Privacy by design** (KVKK/GDPR) | data minimisation, retention, encryption of personal data |

Details and findings live in `docs/security.md` (cosmo-security).

## Quality and process

| id | principle | details |
|---|---|---|
| P-TEST | **Tests where they matter**: unit tests for core logic, a few integration/contract tests at the boundaries, few end-to-end; deterministic | only E2E tests; flaky tests; untested business rules; tests for trivial code |
| P-TDD | **Tests for critical code**: business rules, data integrity, security and money paths, public APIs and contracts, complex algorithms, and one regression test per fixed bug — written first or with the code | a critical rule changed without a test; a bug fixed without a regression test; tests for glue code, layout or getters |
| P-CLEAN-CODE | **Clean code**: meaningful names, small functions, explicit error handling, no dead code or commented-out code | cryptic names, 200-line functions, swallowed errors, dead branches |
| P-DOC | **Documentation and ADRs**: decisions recorded as ADRs (context/decision/consequences) in `docs/architecture.md`; README with how to run; diagrams kept current | decisions only in chat; outdated diagrams |
| P-SEMVER | **Semantic versioning** for releases and public APIs; changelog; lockfiles committed | breaking changes in minor versions; floating dependencies |
| P-REVIEW | **Code review**: small PRs, at least one reviewer, CI green before merge, review checklist (tests, security, naming) | direct pushes to main; huge PRs |
| P-BRANCH | **Branching strategy**: trunk-based development with short-lived branches and feature flags by default; GitFlow only for products with scheduled, multi-version releases — record the choice | long-lived branches drifting for weeks |
| P-CI | **Continuous integration and delivery**: every change built, tested and scanned automatically; reproducible builds | manual builds; "works on my machine" (see cosmo-cicd) |

## Embedded and IoT

For firmware and devices (the Manifest's Embedded preset turns these on). Sources: NASA/JPL "Power of Ten", MISRA C:2023 / MISRA C++,
SEI CERT C, Barr Group Embedded C Coding Standard, IEC 61508 / ISO 26262 practice, ETSI EN 303 645
and IEC 62443-4-2 for device security.

| id | principle | details |
|---|---|---|
| P-EMB-MEM | **No dynamic memory after start-up**: static or init-time allocation, fixed and checked buffer bounds | `malloc` in the main loop, heap fragmentation, unchecked indexes |
| P-EMB-BOUNDED | **Bounded loops, no recursion**: every loop (also retries, polling) has a provable upper bound | `while (!ready) {}` without timeout, recursive parsers |
| P-EMB-ISR | **Short, safe interrupt handlers**: record and signal only; shared data atomic / volatile or in short critical sections | `printf` or allocation in an ISR, torn multi-byte reads |
| P-EMB-HAL | **Hardware behind a HAL**: registers and peripherals only in the HAL / driver layer; application logic builds and is unit-tested on the host | register writes in business logic, logic only testable on the board |
| P-EMB-SAFE-SUBSET | **Safe language subset** (MISRA C/C++, CERT C): fixed-width types, every return value checked, no implicit narrowing or undefined behaviour | `int` for register widths, ignored return codes, signed overflow |
| P-EMB-WARN | **Zero warnings**: strictest compiler warnings as errors plus a static analyser | `-w`, warnings silenced with casts or pragmas |
| P-EMB-FAILSAFE | **Defined safe state**: watchdog, fault handlers and assertions reach a defined safe state and record the cause | silent reset loops, watchdog kicked from an ISR |
| P-EMB-BUDGET | **Memory and timing budgets**: flash, RAM, stack and timing budgets written down; changes report their effect | no map-file review, stack overflow found in the field |
| P-EMB-UPDATE | **Secure firmware and updates**: signed, verified, rollback-safe updates; no hard-coded secrets; debug ports locked in production | unsigned OTA, shared default passwords, open JTAG/SWD |

These are guidance for agents and review; C/C++ projects enforce them with their own tools
(compiler flags, a MISRA checker, cppcheck, clang-tidy) in CI.

## FPGA, HDL and high-level synthesis

For RTL designs, IP cores and HLS kernels (the Manifest's FPGA preset turns these on). Sources: IEEE 1800 SystemVerilog, IEEE 1076 VHDL,
RTCA DO-254 and IEC 61508 practice, AMD/Xilinx UltraFast Design Methodology (UG949), Intel
recommended HDL coding styles; for HLS AMD Vitis HLS, Intel HLS Compiler / oneAPI FPGA, Siemens
Catapult.

| id | principle | details |
|---|---|---|
| P-FPGA-SYNC | **Synchronous design**: one active clock edge per domain, clock enables instead of gated or derived clocks in fabric | combinational loops, inferred latches from incomplete if/case |
| P-FPGA-CDC | **Safe clock-domain crossings**: 2-FF synchronisers for single bits, handshake or async FIFO with Gray pointers for buses; documented and CDC-checked | a bus sampled directly in another domain |
| P-FPGA-RESET | **Documented reset strategy**: one per domain, asynchronous assert / synchronous de-assert | relying on power-up values the device does not guarantee |
| P-FPGA-TIMING | **Complete timing constraints**: clocks, I/O delays, justified false / multicycle paths; positive slack in all corners | unconstrained paths, blanket false paths |
| P-FPGA-VERIFY | **Self-checking verification**: SVA assertions, functional coverage, UVM or cocotb; regression green before synthesis | "verified" by looking at waveforms |
| P-FPGA-SYNTH | **Synthesisable, portable RTL**: simulation-only constructs only in testbenches; zero critical warnings | `#delays` or `initial` logic in RTL, ignored synthesis warnings |
| P-FPGA-FSM | **Explicit, safe state machines**: enumerated states, default / others to a safe state, recovery from illegal states (SEU-aware where safety matters) | a state register with unreachable codes and no recovery |
| P-FPGA-IP | **Wrapped IP, standard interfaces**: vendor primitives behind wrappers; AXI4 / AXI4-Stream / Avalon / Wishbone with a documented protocol | vendor primitives scattered through the design |
| P-FPGA-BUDGET | **Resource and power budgets**: LUT, FF, BRAM, DSP, I/O and power recorded; changes report utilisation and timing | a full device found at the last build |
| P-FPGA-BITSTREAM | **Protected bitstreams**: encrypted and authenticated, JTAG / readback locked in production, keys never in the repository | plain bitstreams, keys in the project folder |
| P-HLS-CSIM | **C simulation and C/RTL co-simulation** with the same self-checking testbench before export | exporting IP that never ran co-simulation |
| P-HLS-SUBSET | **Synthesisable C/C++ subset**: no dynamic memory, recursion or system calls; static loop bounds, fixed-size arrays; ap_int / ap_fixed or ac_int / ac_fixed | `malloc`, `std::vector` growth, unbounded `while` in a kernel |
| P-HLS-PRAGMA | **Deliberate directives**: pipeline / unroll / array partition / dataflow with their II or latency target and reason; the HLS report checked after each change | pragmas copied without checking the achieved II |
| P-HLS-INTERFACE | **Explicit top-level interfaces**: AXI4-Lite control, AXI4 master, AXI4-Stream with documented widths | default interfaces the integrator has to guess |

## AI and machine learning

For model training and inference code — PyTorch, TensorFlow / Keras, scikit-learn, JAX
(the Manifest's AI / ML preset turns these on).
Sources: Google "Rules of Machine Learning" and the ML Test Score, scikit-learn "Common
pitfalls", the PyTorch and TensorFlow reproducibility notes, Model Cards (Mitchell et al.),
Datasheets for Datasets (Gebru et al.), the EU AI Act, KVKK / GDPR.

| id | principle | details |
|---|---|---|
| P-ML-REPRO | **Reproducible training**: seeds and deterministic flags, pinned dependencies; environment, data version and commit recorded per model | "it trained better last week" with no way to rebuild it |
| P-ML-SPLIT | **No data leakage**: split before any fitting; scalers / encoders fitted on training data only; group- or time-aware splits; the test set used once | `fit_transform` on the whole data set, tuning on the test set |
| P-ML-EVAL | **Honest evaluation**: metrics and a baseline chosen before training; variance or confidence intervals; per-slice and fairness metrics where people are affected | one accuracy number on one random split |
| P-ML-PIPELINE | **One preprocessing pipeline** shared by training and serving (scikit-learn Pipeline / ColumnTransformer, Keras preprocessing layers / tf.data, a torch transform module) | feature code copied into the serving service |
| P-ML-TRACK | **Tracked experiments**: parameters, metrics, artefacts, data version, commit (MLflow, Weights & Biases, TensorBoard) | results living only in notebook cells |
| P-ML-SERIAL | **Safe model files**: never load untrusted pickle / joblib / `torch.load(weights_only=False)`; prefer safetensors, ONNX, SavedModel / Keras v3; checksums | loading a downloaded `.pkl` |
| P-ML-DEVICE | **Device-agnostic code**: CPU / CUDA / MPS chosen at run time; batch size and precision configurable; memory and time budgets known | `.cuda()` hard-coded |
| P-ML-NOTEBOOK | **Notebooks for exploration**: production code in tested modules; notebooks committed without outputs or secrets | the training pipeline is a notebook |
| P-ML-CARD | **Model card and datasheet**: intended use, limits, training data, metrics, known biases | a model shipped without a stated purpose |
| P-ML-DATA-RIGHTS | **Data and model rights**: dataset and pretrained-model licences checked; personal data minimised and out of artefacts and logs; EU AI Act risk class recorded | scraped data of unknown licence, personal data in checkpoints |

The FPGA, HLS and ML rules are guidance for agents and review; such projects enforce them with their own tools in CI (Verilator / vendor
lint and CDC tools, simulation regressions, HLS reports; pytest, nbstripout, model and data
validation).

## The Manifest (`.cosmo/manifest.json`, `.cosmo/manifest.md`)

A workspace can turn principles into **rules** agents follow. The Manifest is optional: without
one, agents work like a plain editor. The user picks one or more presets (Web, Desktop, Library,
CLI, Embedded, FPGA, AI/ML); each switches on a set of the rules above, and the user can switch
rules on or off and set each to **Required** (firm: ask the user before deviating) or
**Recommended** (the default; deviate only with a reason you state). Nothing is enforced by a gate:
the levels tell agents how much room they have.

The embedded (P-EMB-*), FPGA (P-FPGA-*, P-HLS-*) and ML (P-ML-*) rules appear only in manifests
whose presets use them.

**Several projects in one workspace.** A monorepo (a desktop app, a Go service, firmware, an FPGA
design, an ML model…) lists them under `projects`: each has a name, its folders and one or more
presets with their own rules. A file follows the project whose folder holds it most specifically;
files outside every project follow the workspace-wide rules. Several presets in one project are
merged: the union of their rules, the stricter level where they differ. Cosmo gives an agent only
the rules of the projects its task touches; `.cosmo/manifest.md` has all of them.

## Using this reference

- **cosmo-architecture:** choose architecture style, layering and integration patterns from this
  list and cite the ids in ADRs.
- **cosmo-uml:** name patterns with stereotypes; keep dependencies pointing inward.
- **cosmo-design-review:** record adopted principles and review the design and code against them
  (`docs/design-principles.md`); suggest Manifest changes to the user rather than editing it.
- **cosmo-tasks:** acceptance criteria may cite principle ids ("The domain layer has no ORM
  imports (P-HEX)").
