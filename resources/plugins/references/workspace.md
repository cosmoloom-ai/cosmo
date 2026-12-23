# Cosmo workspace conventions

A Cosmo workspace is a project folder with a `.cosmo/` folder at its root. Cosmo (the desktop app)
and every agent read and write the same files there.

```
.cosmo/intent.md            what the user wants to build (the Plan's Intent column)
.cosmo/requirements.json    requirements, ids R-001… (the Plan's Requirements column)
.cosmo/tasks.json           tasks (the Plan's Tasks column and the task board)
.cosmo/pipeline.json        which optional design steps are on and when they last ran (the app's)
.cosmo/manifest.json/.md    the Manifest: engineering rules per project type (optional)
.cosmo/memory/*.md          shared memory, one topic per file
.cosmo/diagrams/<name>.json diagrams drawn in the app
.cosmo/ui/<name>.html       UI screens, indexed in .cosmo/ui/screens.json
.cosmo/skills/              these skills (written by the app)
diagrams/*.cosmo.json       diagrams written by skills (shown in the app too)
ux/*.cosmo.json             UX flow diagrams written by skills
docs/                       documents (Markdown)
contracts/                  API contracts (OpenAPI 3.1, AsyncAPI 3)
```

`bus/`, `runs/`, `worktrees/` and `missions/` under `.cosmo/` are runtime state: never edit them.

## The design flow

Only two parts are always there: the **intent** and the **requirements**. Tasks are generated from
them. Everything else is optional and exists only when the user asked for it: architecture and
diagrams, the database design, API contracts, UI design and documents. Do not create optional
artefacts nobody asked for; when one would clearly help, say so in your report.

## Shared files

| file | written by | purpose |
|---|---|---|
| `.cosmo/intent.md` | the user, the Plan's interview, cosmo-analyze | the product intent |
| `.cosmo/requirements.json` | cosmo-requirements, cosmo-analyze, the user | requirements (IEEE 29148 style) |
| `.cosmo/tasks.json` | cosmo-tasks, the user | tasks linked to requirement ids |
| `docs/standards.md` | cosmo-standards | standards that apply, obligations and gaps |
| `docs/architecture.md` | cosmo-architecture | architecture description and decisions (ADR-n) |
| `docs/data-model.md` | cosmo-erd | table purposes, indexes, personal-data columns |
| `docs/design-principles.md` | cosmo-design-review | adopted principles and review findings (DR-n) |
| `docs/security.md` | cosmo-security | dependency findings, threat model, OWASP mapping (SEC-n) |
| `docs/test-plan.md` | the Plan | what is critical and how it is tested |
| `docs/cicd.md` | cosmo-cicd | pipeline stages, environments, secrets |
| `docs/cloud-architecture.md` | cosmo-cloudarch | providers, regions, service mapping, HA/DR, cost |
| `docs/analysis.md` | cosmo-analyze (on request) | analysis report of an existing code base |
| `contracts/*.yaml` | cosmo-api | API contracts; operations cite `x-cosmo-requirements` |

### `.cosmo/requirements.json`

A JSON array. Ids are permanent: never renumber, never reuse an id for a different requirement;
a new requirement gets the next free number.

```json
[{ "id": "R-001", "kind": "functional", "priority": "must",
   "text": "The system shall let a customer reorder a past order in one step.",
   "acceptance": "A past order shows a Reorder button\nReorder fills the cart with the same items" }]
```

`kind` is `functional` or `non_functional`; `priority` is MoSCoW: `must`, `should`, `could`, `wont`.

### `.cosmo/tasks.json`

A JSON array of tasks. Read it directly, but change it only with the `cosmo task` command (it locks
the file; a whole-file write of your own can wipe tasks the app or another agent added meanwhile):

```
cosmo task list
cosmo task add "Add the reorder button" --detail-file detail.md --accept "A past order shows a Reorder button" --needs t-<id> --req R-001 [--main]
cosmo task update <id> [--title "…"] [--detail "…" | --detail-file <file>] [--accept "…"] [--needs t-<id>] [--req R-002]
cosmo task status <id> todo|doing|review|done
cosmo task done <id>
```

Never change a task another agent is working on (`status` `doing` or `review`).

```json
[{ "id": "t-<unique>", "title": "Add the reorder button", "detail": "What to do.",
   "status": "todo", "criteria": [{ "text": "A past order shows a Reorder button", "met": false }],
   "needs": ["t-<id of a task that comes first>"], "requirements": ["R-001"], "placement": "worktree",
   "created": 1765000000, "updated": 1765000000 }]
```

`status`: `todo`, `doing`, `review`, `done`. `criteria` say what is true when the task is done, one checkable
sentence each (`--accept`, once for each). `needs` are the tasks that have to be done first. `placement`: `worktree` (own branch and folder) or
`main`. `created`/`updated` are Unix seconds. `cosmo task add` picks a unique id and a `created`
after every existing task.

## Keeping diagrams true to the code

Diagrams are part of the design. When you change code, look for diagrams whose nodes link the
files you changed (`data.code`) or that describe the module you changed, and update them in the
same run if the structure changed: a module, service, class, endpoint, table, dependency or
deployment unit added, removed, renamed or moved. A purely internal change (a fix inside a
function, formatting, tests) needs no diagram change. Name the diagrams you updated in your report.

## Ids that cross documents

| id | defined in |
|---|---|
| `R-nnn` | `.cosmo/requirements.json` |
| `ADR-n` | `docs/architecture.md` |
| `STD-n`, `GAP-n` | `docs/standards.md` |
| `SEC-n` | `docs/security.md` |
| `DR-n` | `docs/design-principles.md` |
| `P-…` | the Manifest and `principles.md` |

A user's own documents may use their own ids (FR-12, NFR-3); keep them as they are. Ids are
permanent: never renumber; strike removed items through (`~~R-004~~`).

## Tests

Write tests only for the parts where a mistake is costly: business rules, data integrity,
security and money paths, public APIs and contracts, complex algorithms, and one regression test
per fixed bug. Do not add tests for glue code, UI layout, simple accessors or trivial changes.

## Language

Write documents, diagram labels and task titles in the language of `.cosmo/intent.md`, else the
language of the user's request. When updating a document, keep its language. Keep code
identifiers, ids, file names and diagram `id`s in English/ASCII.
