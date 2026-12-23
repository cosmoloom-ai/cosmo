---
name: cosmo-architecture
description: "Design a software architecture in a Cosmo workspace: classify the project, choose the diagrams it needs, draw them as Cosmo diagrams (high-level, C4, microservices, data flow, deployment) and write a short architecture description with decisions. Use when the user asks for system architecture, which diagrams a project needs, C4, service boundaries, technology choices or architecture decisions."
references: workspace, diagram-format, diagram-architecture, diagram-uml, diagram-selection, principles, principles-special, hardware-diagrams, model-architecture
metadata:
  short-description: design or draw the architecture (C4, services)
---

# cosmo-architecture

Outputs (only what the user asked for; every diagram is optional):
- the architecture diagrams this skill owns (owner table in `references/diagram-selection.md`):
  `diagrams/high-level.cosmo.json` (`high-level`), `diagrams/system-context.cosmo.json`
  (`c4-context`), `diagrams/containers.cosmo.json` (`c4-container`),
  `diagrams/<container>-components.cosmo.json` (`c4-component`),
  `diagrams/microservices.cosmo.json` (`microservice`), `diagrams/<system>-dfd-0|1.cosmo.json`
  (`dataflow`), the first `diagrams/deployment.cosmo.json` (`uml-deployment`); for ML projects
  `diagrams/model-<name>.cosmo.json` (`nn-architecture`), for embedded projects
  `diagrams/hw-<board>.cosmo.json` (`hw-schematic`), for FPGA projects
  `diagrams/fpga-<design>.cosmo.json` (`fpga-block`);
- `docs/architecture.md`: a short ISO/IEC/IEEE 42010 architecture description with decisions.

Before writing read `references/workspace.md` and `references/diagram-format.md`. Read the others
only when the work needs them:

| for | read |
|---|---|
| microservice, data flow, high-level, AI / ML | `references/diagram-architecture.md` |
| deployment | rule 6 in `references/diagram-uml.md` |
| choosing the diagrams yourself | `references/diagram-selection.md` |
| decisions and `docs/architecture.md` | `references/principles.md` (firmware, FPGA, ML also `references/principles-special.md`) |
| the inside of a model | `references/model-architecture.md` |
| hardware | `references/hardware-diagrams.md` |

## Steps

1. Read `.cosmo/intent.md`, `.cosmo/requirements.json`, the Manifest (`.cosmo/manifest.md`, if
   any), `docs/standards.md`, `docs/security.md`, `docs/design-principles.md`, an existing
   `docs/architecture.md` and the existing diagrams (`diagrams/`, `.cosmo/diagrams/`; the
   deployment diagram may belong to cosmo-cicd). If code exists, skim its manifests and layout so
   the architecture matches what is there.
2. **Which diagrams.** If the request names them (the Plan's "Architecture & diagrams" step lists
   the ones the user ticked), draw exactly those. Otherwise classify the project as in
   `diagram-selection.md`, take the recommended ones for its type and traits, and say in your
   report which you drew and which you left out.
3. **Stakeholders and concerns (42010):** from the requirements list the stakeholders (users,
   operators, developers, security and compliance, business owner) and their concerns, each tied
   to requirement ids. Every concern is addressed by a view or a decision.
4. **High-level view:** `zone` frames for the layers or places (clients, application, data,
   external services, or a cloud account and region) with the main blocks inside, and only the
   connections that explain how the system works. Readable by non-specialists; at most ~15 boxes.
5. **Context (C4 level 1):** the system as one `system` node, the people who use it and the
   external systems it talks to; edge labels say what flows.
6. **Containers (level 2):** the deployable units — web app, mobile app, API, workers, databases,
   queues — each with `data.technology` and 1–3 `data.responsibilities`; `uses` edges carry the
   protocol.
7. **Components (level 3)** only where it adds insight. Choose the internal style (P-LAYER, P-HEX,
   P-MODMONO, P-DDD bounded contexts) and say which in a decision.
8. **Microservices**, when drawn: one `service` per deployable service with its own database, the
   gateway and clients, `request` edges for synchronous calls, `publish` / `subscribe` through a
   broker for events. Boundaries follow bounded contexts; justify the split in a decision.
9. **Data flow**, when drawn: level 0 the system as one process with its external entities;
   level 1 the main processes, data stores and `trust-boundary` frames. Every flow is labelled with
   the data and touches a process; mark personal and payment data.
10. **Deployment**, when drawn and missing: the first runtime view (environments, nodes,
    artifacts). Never overwrite one cosmo-cicd already wrote — merge. A cloud-hosted system's
    provider view belongs to cosmo-cloudarch.
11. **Code links:** when code exists, put `data.code` on containers, components, services and
    processes.
12. **Standards and security on elements:** `data.standards` with the clauses from
    `docs/standards.md` an element satisfies; `data.security` with the controls the design puts on
    it ("TLS 1.3", "OIDC + PKCE", "encryption at rest") and open threats from `docs/security.md`.
    Merge; never drop entries other skills wrote.
13. Write or update `docs/architecture.md` (structure below) when the user asked for documents or
    for the architecture as a whole; a diagram-only request needs no document.
14. Report with `cosmo done`: the project type and why, the diagrams you created or updated, the
    ones you would add next, and the decisions you recorded.

## AI / ML systems

For an ML project the high-level and data-flow views follow the model's life cycle, left to right:
data (`dataset`, `labeling`) → features (`feature-store`) → training (`training`,
`experiment-tracking`) → registry (`model-registry`, `model`) → serving (`inference`; for LLM
systems also `llm`, `prompt`, `embedding`, `vector-db`, `agent`) → monitoring, with a feedback edge
back to data or training. Set `data.mlRole` on every node and `data.tech` when a product is chosen
("PyTorch", "MLflow", "Qdrant"). Put personal or licensed training data behind a trust boundary.

The inside of a model is an `nn-architecture` diagram (rule 23 in
`model-architecture.md`): layers with type, key parameters, output shape and parameter count;
repeated stages as blocks with `repeat`; `forward`, `skip` and `attention` edges. **Read, never
run** the code, and never guess a shape or a count: write `null`.

## Hardware

Embedded boards get a system-level `hw-schematic` (rule 24): parts with kind, part number,
package and block-level pins; `net` edges with bus, net name, address and voltage; power domains as
frames so the power tree reads source → regulator → domain. It is a design and review view, not
the EDA schematic. FPGA designs get an `fpga-block` (rule 25): blocks with type, vendor IP, params
and ports (each bus interface one port); `signal`, `clock` and `reset` edges; clock domains as
frames; every crossing names its synchroniser in `data.cdc` (P-FPGA-CDC). From existing files read
them as `hardware-diagrams.md` describes; never run EDA or FPGA tools, never guess a value.

## Document structure (`docs/architecture.md`)

```markdown
# Architecture

> Sources: … · Standard: ISO/IEC/IEEE 42010 · Updated: <YYYY-MM-DD>

## Overview
Two or three sentences: the architecture style and the diagram files.

## Stakeholders and concerns
| Stakeholder | Concern | Source (requirement / standard) | Addressed in (view / ADR) |

## Views
| Viewpoint | View (file) | Concerns addressed |

## Technology choices
| Area | Choice | Why | Alternatives considered |

## Design principles
Principle ids from `principles.md` (and the Manifest's Required rules) with one line each.

## Decisions
### ADR-<n> <title>
**Context** … **Decision** … **Consequences** … **Related:** requirement / STD / SEC / P- ids

## Risks and open questions
```

## Rules

- Favour the simplest architecture that meets the requirements: a modular monolith beats
  microservices unless a requirement demands otherwise (P-MODMONO, P-KISS). Say why when you
  choose more.
- Names stay consistent across views, documents and requirements (ubiquitous language). Put
  requirement ids in `data.requirements` on the nodes that satisfy them.
- Updating: keep node ids and positions; merge changes.
- Do not write application code or CI/CD pipelines here.
