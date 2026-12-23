---
name: cosmo-design-review
description: Review diagrams and code against the workspace Manifest (.cosmo/manifest.md) and the adopted design principles (SOLID, DRY, KISS, YAGNI, clean architecture, DDD, patterns) with concrete findings and fix tasks. Use when the user asks for a design or code review against principles, technical debt, pattern advice, or which principles to adopt.
references: principles, principles-special, workspace
metadata:
  short-description: check code and diagrams against the manifest and design principles
---

# cosmo-design-review

Outputs:
- `docs/design-principles.md` — the principles and patterns this project adopts, then review
  findings (ids `DR-n`);
- fix tasks in `.cosmo/tasks.json` for the findings that matter.

`references/principles.md` is the catalogue: every principle has an id (`P-SRP`, `P-HEX`,
`P-API-IDEM`…); cite those ids. Firmware, FPGA and ML projects have theirs in
`references/principles-special.md`. Read `references/workspace.md` first.

Part A (adopted principles) always runs; part B (review) runs when there is something to review:
diagrams beyond the context level, or code.

## Steps

1. **Context.** Read `.cosmo/intent.md`, `.cosmo/requirements.json` (non-functional requirements
   decide which principles matter), the Manifest (`.cosmo/manifest.md` — the rules agents already
   follow; it may be absent), `docs/architecture.md`, `docs/standards.md`, `docs/security.md`, the
   diagrams, an existing `docs/design-principles.md` (then **update**: keep `DR-n` ids, mark fixed
   ones Fixed) and `.cosmo/tasks.json`. If code exists, map its layout (folders, modules, entry
   points, tests) before reading files in depth.
2. **Part A — adopted principles.** Decide what this project adopts, each with one line of *why*
   tied to requirements, decisions or team size: architecture style (P-LAYER, P-HEX, P-MODMONO…)
   and module boundaries; the patterns used or planned and where; API, error-handling,
   observability and testing conventions; versioning, branching and review rules. Record
   principles deliberately **not** adopted with the reason ("CQRS: reads and writes do not
   diverge — P-YAGNI"). This is a decision record, not the catalogue.
3. **Part B — review** against the Manifest rules for the part of the code you look at (Required
   first) and the adopted principles.
   - **Diagrams:** dependency direction in component diagrams (inward, no cycles); classes with too
     many responsibilities; deep inheritance; aggregates referencing each other by object instead
     of id; services sharing a database; synchronous chains that hurt a requirement; missing error
     paths in sequence, activity and UX flows; names that differ between requirements, diagrams
     and code.
   - **Code:** imports that break layering (domain → framework or ORM), cycles, very large files or
     functions (a smell, not a rule), duplicated business rules, swallowed errors, remote calls
     without timeouts, N+1 queries, config or secrets in code, unstructured logging, and **critical
     logic without tests** (business rules, data integrity, security and money paths, public
     APIs). Do not report missing tests for trivial code. Use search and read representative files;
     never claim to have read code you did not open.
   - Every finding needs **evidence**: `path/to/file.ts:42` or `diagram.cosmo.json#NodeId`.
4. **Severity:** Critical (wrong behaviour, data loss or a security hole now), High (blocks a
   requirement or makes the next features expensive), Medium (local design debt), Low (style,
   naming). Be sparing; group repeated instances into one finding with several locations.
5. Write `docs/design-principles.md` (structure below) in the workspace language.
6. **Manifest.** The Manifest is optional and belongs to the user. Never create or change
   `.cosmo/manifest.json` on your own: suggest the rules to switch on, off, or to Required in your
   report (the user applies them on the Manifest page). Edit it only when the user asked you to set
   it up; then keep its format (`presets`, `rules` with `enabled` / `level` / `note`, `projects`),
   keep every choice the user made, and change only what the review decided.
7. **Fix tasks** for Critical, High and Medium findings: one task per finding or group, title with
   the `DR-n` id, a checkable "Done when" ("no `prisma` import left under `src/domain`"); skip
   tasks that already exist. Add them with `cosmo task add` (never by writing `.cosmo/tasks.json`).
8. Report with `cosmo done`: adopted style and key patterns, counts by severity, the top three
   findings, the tasks you added, and any Manifest changes you suggest.

## Document structure

```markdown
# Design principles

> Sources: … · Updated: <YYYY-MM-DD>

## Adopted principles
| Principle (id) | How it is applied | Why | Basis (ADR / requirement) | Manifest level |

## Not adopted (for now)
| Principle / pattern | Why not now | When to reconsider |

## Patterns in use
| Pattern | Where (diagram#node / code path) | Problem it solves |

## Team rules
Short, checkable rules: dependency direction, error format, log fields, which code needs tests,
review rules, versioning.

## Findings
| Id | Severity | Principle | Finding | Evidence | Recommendation |
| DR-1 | High | P-HEX, P-DIP | The domain layer uses the ORM client directly | src/domain/order.ts:3 | Add an OrderRepository port; move the ORM adapter to infrastructure |
```

## Rules

- Recommend the simplest fix that removes the problem; never recommend a pattern without naming
  the problem it solves (P-KISS and P-YAGNI apply to the review too).
- Respect recorded decisions: review against an ADR that chose something deliberately; propose
  revisiting it only with new evidence.
- Do not refactor code or edit diagrams here; findings become tasks.
- Security findings belong to cosmo-security: point to `docs/security.md` instead of duplicating.
- `DR-n` ids are permanent.
