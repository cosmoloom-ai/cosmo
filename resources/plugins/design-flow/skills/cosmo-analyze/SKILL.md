---
name: cosmo-analyze
description: "Reverse-engineer an existing code base into Cosmo's design flow without changing the source: by default the intent and the requirements the code implements; on request diagrams of the as-is system and recreations of its screens. Use when a folder with existing code is opened or the user asks to analyse, document or map a project."
references: workspace, diagram-format, diagram-uml, diagram-architecture, diagram-selection, ux-screens, hardware-diagrams, model-architecture
metadata:
  short-description: "document existing code: intent, requirements, diagrams, screens"
---

# cosmo-analyze

Turns an existing project into Cosmo's design flow by reading its code. You **never modify source
files**: you only write the Cosmo outputs below.

## 1. Scope

By default produce **only the intent and the requirements** the code implements: in Cosmo's
design flow these two are the core; diagrams, UI recreations and documents are added only when the
user asks for them. The request (or the Plan's "Analyse this project" options) names any extras:

| asked for | produce |
|---|---|
| (default) | `.cosmo/intent.md` and `.cosmo/requirements.json` (step 3) |
| diagrams | the as-is architecture and UML diagrams (step 4) |
| UI | recreations of the real screens and the UX flow (step 5) |
| documents | `docs/architecture.md`, `docs/analysis.md` (step 6) |

## 2. Inventory (always)

Read the repository before writing anything:
- languages, frameworks, package managers and their manifests; entry points (main files, servers,
  CLI commands, app shells);
- modules, packages and services and how they depend on each other;
- data layer: migrations, ORM models, schema files; external stores (database, cache, queues);
- interfaces: HTTP routes, GraphQL / gRPC / OpenAPI specs, events, scheduled jobs, CLI commands;
- UI: pages, routes, screens and navigation, the styling system, platforms;
- tests (frameworks, where, rough coverage), CI/CD files, Dockerfiles, IaC;
- existing README, docs and decision records.

Skip dependencies, build output, generated and lock files. On a large repository read the entry
points, the main modules and representative files per layer, and say what you did not read. Keep
the evidence for every claim as workspace-relative file paths. Record the key facts (stack, how to
run and test, conventions, where the domain code lives) in shared memory:
`cosmo memory add project "…"`.

## 3. Intent and requirements (default)

- `.cosmo/intent.md`: what the product is and for whom, its main capabilities, constraints visible
  in the code, and what is clearly unfinished. Under 250 words.
- `.cosmo/requirements.json` (format in `references/workspace.md`): the behaviour the code
  implements today, as "The system shall …" requirements with acceptance criteria and MoSCoW
  priority (what exists and works is usually Must; obvious gaps are Should or Could). If the file
  already has requirements, keep their ids and add new ones with the next free numbers.
- Mark guesses: write "assumed:" in the acceptance criteria or say so in your report.

These need only the inventory: do not draw diagrams or recreate screens for them.

## 4. Diagrams (on request)

Follow `references/diagram-format.md` and the part it names for the kinds you draw
(`references/diagram-uml.md`, `references/diagram-architecture.md`); when the request leaves the
choice to you, `references/diagram-selection.md`. Draw the system **as
the code is today**, not an ideal design: the high-level view; C4 context and container (component
for the main container); the class or package diagram of the core domain; the ER diagram from
migrations and models; one to three sequence diagrams of the most important flows (follow a real
request through route → service → data); deployment from Dockerfile, compose, Kubernetes or CI when
present; microservice or data-flow views only when the code has them.
- **Every node gets `data.code`**: the files or globs that implement it. Put the files you read in
  `meta.sources`; mark guesses in `data.notes` ("assumed: …").
- Models (ML projects): one `nn-architecture` diagram per trained or served model, read from the
  code as `references/model-architecture.md` describes. Never run or import the model.
- Hardware (embedded and FPGA projects): the board's `hw-schematic` and the design's `fpga-block`,
  read from KiCad, CubeMX, devicetree, RTL, Vivado or Quartus files as
  `references/hardware-diagrams.md` describes. Never run EDA or FPGA tools; unknown values are
  `null`.
- Keep diagrams readable: at most ~25 nodes each; split large systems.

## 5. UI (on request)

Follow `references/ux-screens.md`. If the project has no user interface (library, CLI, backend
only), say so and skip. Find the real screens from the router and page files, pick the key ones
per flow (up to ~12), and recreate each faithfully as `.cosmo/ui/<name>.html` — the same layout,
sections, labels, fields, buttons, tables and navigation, with the project's colours and fonts —
plus its entry in `.cosmo/ui/screens.json`. Do not invent features. Add the UX flow diagram with
`data.code` on each screen node.

## 6. Documents (on request)

Mark every statement as observed (with the file) or assumed.
- `docs/architecture.md`: the as-is architecture (stakeholders, concerns, views referencing the
  diagrams, decisions visible in the code, risks).
- `docs/analysis.md`: stack, structure, quality observations (tests on the critical parts, typing,
  docs, consistency), technical debt and risks, security-relevant notes (secrets in the repository,
  old or unmaintained dependencies — point to cosmo-security for a full scan), suggested next steps.

## 7. Follow-up tasks (optional)

For clear gaps (critical logic without tests, obvious bugs, missing docs) you may add tasks in the
cosmo-tasks format with `cosmo task add` (never by writing `.cosmo/tasks.json`). Do not fix anything.

## Report

With `cosmo done`: the scope you produced, the files you wrote, what you skipped or sampled and why,
and the most important observations.
