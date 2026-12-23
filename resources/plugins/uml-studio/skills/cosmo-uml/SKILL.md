---
name: cosmo-uml
description: Create and update UML diagrams (use case, class, package, component, sequence, state, activity, deployment) as Cosmo diagrams in .cosmo/diagrams, from requirements or from existing code. Use when the user asks for a UML, class, sequence, state, activity, use case or deployment diagram.
references: diagram-format, diagram-uml, diagram-selection
metadata:
  short-description: draw UML diagrams
---

# cosmo-uml

Write UML diagrams the user will keep editing in Cosmo's diagram editor. Read
`references/diagram-format.md`; for deployment, sequence, use case, activity and package diagrams
also `references/diagram-uml.md`; and only when you choose which to draw
`references/diagram-selection.md`. Diagrams are optional: draw what the user asked for.

## Choose the diagram

| user asks for | kind | file |
|---|---|---|
| domain model, entities and their behaviour | `uml-class` | `diagrams/<area>-classes.cosmo.json` |
| packages, modules or layers and their dependencies | `uml-package` | `diagrams/packages.cosmo.json` |
| components with provided / required interfaces | `uml-component` | `diagrams/<area>-components.cosmo.json` |
| the lifecycle of one thing (order status, subscription) | `uml-state` | `diagrams/<thing>-states.cosmo.json` |
| how objects or services interact in one scenario | `uml-sequence` | `diagrams/<flow>-sequence.cosmo.json` |
| who uses the system for what | `uml-usecase` | `diagrams/usecases.cosmo.json` |
| a process or algorithm with branches and parallel work | `uml-activity` | `diagrams/<process>-activity.cosmo.json` |
| where artifacts run | `uml-deployment` | `diagrams/deployment.cosmo.json` (usually cosmo-cicd's) |

If the same diagram already exists in `diagrams/` or `.cosmo/diagrams/`, update it there. Asked
for "the UML" without a kind: draw the use case diagram, the core class diagram and sequence
diagrams for the two or three most important flows, and say what else would help.

## Steps

1. Read `.cosmo/intent.md`, `.cosmo/requirements.json`, `docs/architecture.md`, the existing
   diagrams and UX flows. Reuse names from the architecture and the requirements, and their ids.
2. **From code** (when asked to diagram existing code, or the code already models the area): read
   the source and mirror the real classes, fields, methods and calls; do not invent members or
   messages. List the files in `meta.sources`.
3. **Class diagrams:** `class` / `interface` / `enum` nodes with `data.attributes` and
   `data.methods` (`visibility` `+ - # ~`, types in the code's language); only members that matter
   (2–6 attributes, 1–5 methods). Relations: `inheritance` (child → parent), `implementation`,
   `composition`, `aggregation`, `association` with cardinalities, `dependency`. Name patterns
   with `data.stereotype` ("repository", "aggregate root", "value object") and keep dependencies
   pointing toward the domain (P-DIP, P-HEX).
4. **Package diagrams:** one `package` per module or layer (from the folders when code exists),
   key classes in `data.elements` or nested through `data.contains`; `import` / `dependency` edges
   from real imports; no cycles — report any you find (P-ACYCLIC).
5. **Component diagrams:** components with `data.responsibilities`, provided interfaces,
   databases and queues where relevant; no cycles.
6. **State diagrams:** one `initial`, named states (`data.entry` / `data.exit` when they do
   something), `choice` for branches, `final` where the lifecycle ends; transitions with
   `data.trigger` and optional `data.guard`.
7. **Sequence diagrams**, one per key flow: lifelines in file order (initiating actor first, then
   participants, then databases, queues, external systems); `message` edges with the call as
   `label`, `data.order` 1, 2, 3… without gaps, `data.messageType` (`sync`, `async`, `reply`,
   `create`). Cover the happy path **and** the main error path with `data.fragment`
   (`"alt [payment ok]"` … `"else"`, `"loop [each item]"`, `"opt [coupon]"`). Cite the requirement
   ids in the description. 4–8 lifelines, up to ~25 messages.
8. **Use case diagrams:** one `system` boundary, actors from the requirements' roles, use cases as
   verb phrases with `data.requirements`; `association`, `include` (base → included), `extend`
   (extension → base, condition in `label`), `inheritance` between actors.
9. **Activity diagrams:** one `initial`, actions as verb phrases, `decision` / `merge` with guards
   on the outgoing flows, `fork` / `join` for parallel work, the failure branches included.
10. **Code links and security:** `data.code` on elements that exist in code; `data.security` on
    elements that handle authentication, secrets, tokens, payment or personal data, and
    `data.standards` with the clauses from `docs/standards.md` they implement.
11. Check: every edge endpoint exists, types fit the kind, ids are stable, sequence orders are
    unique, activity and state diagrams have one `initial`.
12. Report with `cosmo done`: the files written, what each shows, assumptions.

## Updating

Read the file, change it in place, keep node ids and positions, and keep members the user added by
hand unless they contradict the code or requirements (then say so). When inserting a message into
a sequence, renumber the later `data.order` values.
