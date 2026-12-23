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
