# Cosmo diagram format (v1)

Cosmo diagrams are JSON files the Cosmo desktop app opens in its visual editor. People drag
nodes, rename them and add edges there, so write files that stay readable and stable.

- **Location:** skills write architecture, UML, ERD, deployment, microservice, data flow,
  high-level, hardware and model diagrams to `diagrams/`, UX flows to `ux/`. Diagrams drawn in
  the app live in `.cosmo/diagrams/<slug>.json`. Cosmo lists and edits all three; when a diagram
  already exists in one of them, update it there instead of creating a second one.
- **File name:** `<slug>.cosmo.json` (in `.cosmo/diagrams/`: `<slug>.json`), slug in kebab-case
  ASCII (`order-service.cosmo.json`).

## Shape

```json
{
  "version": 1,
  "kind": "uml-class",
  "title": "Ordering",
  "description": "Orders, payments and refunds",
  "nodes": [
    { "id": "Order", "type": "class", "label": "Order",
      "data": { "attributes": [{ "name": "id", "type": "UUID", "visibility": "-" }],
                "methods": [{ "name": "pay", "params": "amount: Money", "returns": "Payment", "visibility": "+" }] } },
    { "id": "Payment", "type": "class", "label": "Payment",
      "data": { "attributes": [{ "name": "amount", "type": "Money", "visibility": "-" }] } }
  ],
  "edges": [
    { "id": "e1", "source": "Order", "target": "Payment", "type": "composition",
      "data": { "sourceCardinality": "1", "targetCardinality": "0..*" } }
  ],
  "meta": { "generatedBy": "cosmo-uml", "sources": [".cosmo/requirements.json"] }
}
```

## Rules

The numbers are the same in every part. Rules for one family of diagrams are in a part of their
own; read only the one you draw:

| part | rules | kinds |
|---|---|---|
| `diagram-uml.md` | 6–9, 16 | deployment, sequence, use case, activity, package |
| `diagram-architecture.md` | 17–19, 21, 22 | microservice, data flow, high-level, cloud; AI building blocks |
| `model-architecture.md` | 23 | the inside of a model |
| `hardware-diagrams.md` | 24, 25 | embedded schematic, FPGA |

1. `id` values are stable identifiers (letters, digits, `_`, `-`; start with a letter). Never
   rename an existing node's `id` when updating a diagram: the editor keys positions and
   edges on it. Prefer meaningful ids (`OrderService`, `users`) over `n1`.
2. **Positions:** omit `position` for new nodes; the editor lays them out. When updating an
   existing file, keep every existing `position` exactly as it is. Never guess coordinates: boxes
   grow with their description, so guessed positions overlap. When the editor finds overlapping
   boxes or frames that do not hold their members, it shows the diagram auto-arranged and lets the
   user save that layout.
3. Every edge's `source` and `target` must be an existing node `id`.
4. Only use node and edge types allowed for the diagram's `kind`:

| kind | node types | edge types |
|---|---|---|
| `c4-context` | person, system, external-system, note | uses |
| `c4-container` | person, container, database, queue, external-system, note | uses |
| `c4-component` | component, database, queue, external-system, container, note | uses |
| `uml-class` | class, interface, enum, package, note | association, inheritance, implementation, dependency, aggregation, composition |
| `uml-component` | component, interface, package, database, queue, actor, note | dependency, uses, association |
| `uml-state` | initial, state, choice, final, note | transition |
| `erd` | entity, note | relationship |
| `ux-flow` | start, screen, action, decision, end, note | navigate |
| `uml-deployment` | node, artifact, database, queue, external-system, note | uses, dependency |
| `uml-sequence` | participant, actor, database, queue, external-system, note | message |
| `uml-usecase` | actor, usecase, system, note | association, include, extend, inheritance |
| `uml-activity` | initial, action, decision, merge, fork, join, final, note | flow |
| `uml-package` | package, class, interface, note | import, merge, dependency |
| `microservice` | client, api-gateway, service, database, broker, queue, external-system, zone, note | request, publish, subscribe, uses |
| `dataflow` | external-entity, process, datastore, trust-boundary, note | dataflow |
| `high-level` | zone, person, client, api-gateway, service, system, database, queue, external-system, note | uses, request, publish, dataflow |
| `nn-architecture` | layer, block, note | forward, skip, attention |
| `hw-schematic` | part, zone, note | net |
| `fpga-block` | ip, zone, note | signal, clock, reset |

5. Edge direction: `inheritance`/`implementation` point from the child to the parent;
   `uses`/`dependency` point from the user to the used thing; `navigate` points from the
   screen the user leaves to the one they reach. In `uml-deployment`, `dependency` points
   from an `artifact` to the `node` it is deployed on (label it "deploy"), and `uses` is
   runtime communication between nodes with the protocol in `data.technology`.
10. Keep one concern per diagram and at most about 25 nodes; split bigger models into
   several files and mention the others in `description`.
11. Write labels and descriptions in the language of the workspace's documents.
12. Set `meta.generatedBy` to the skill name and `meta.sources` to the files you read.
13. When updating, read the current file first and change it in place (merge); do not
   regenerate it from scratch.
14. **Security and standards on any node:** `data.security` lists security controls or
    threats on that element ("TLS 1.3", "Argon2id password hash",
    "STRIDE-T: no webhook signature check"); prefix threats with their STRIDE letter
    (`STRIDE-S|T|R|I|D|E:`) so they are told apart from controls. `data.standards` lists
    the standard clauses the element satisfies ("IEEE 42010", "OWASP ASVS V2",
    "GDPR Art. 32"), using the names in `docs/standards.md`. Both are arrays of short
    strings; merge into them, never drop entries another skill wrote.
15. **Frames (`zone`, `trust-boundary`, `package`, `block`):** a frame draws a box around other nodes.
    In a `uml-usecase` diagram the `system` boundary is a frame too when it lists its use cases in
    `data.contains`. List the member node ids in the frame's `data.contains`; a node sits in at most one frame,
    frames may nest (a zone inside a zone). Omit `position` and `data.size` on new frames: the
    editor fits them around their members. Edges connect the members, not the frames (an edge
    to a frame is allowed only when the whole frame is meant, e.g. "Mobile clients → Cloud").
20. **Code links (`data.code`):** on nodes that are implemented by code (classes, components,
    services, packages, processes, entities, containers) list the workspace-relative files or
    globs that implement them: `["src/orders/**"]`, `["src/orders/order.service.ts"]`. Keep
    them accurate when code moves: agents use them to find the diagrams to update when they
    change code.
