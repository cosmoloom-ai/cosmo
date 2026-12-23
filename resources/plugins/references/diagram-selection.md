# Choosing diagrams by project type

Not every project needs every view, and in Cosmo every diagram is optional: the user turns on
the Plan's "Architecture & diagrams" step and ticks the diagrams they want; Cosmo pre-ticks the
ones marked R below for the project type. When you are asked to choose yourself, classify the
project, take the R diagrams of its type plus what the traits in section 3 add, and say in your
report which you drew and which you left out. Keep the set small: 5–9 diagrams for most
projects.

## 1. Classify the project

Read `.cosmo/intent.md`, `.cosmo/requirements.json` and, when code exists, the manifests and
folder layout (package.json, go.mod, pyproject.toml, *.csproj, Cargo.toml, android/, ios/, Dockerfile,
serverless.yml, k8s/, firmware sources…). Pick the **one** type that describes what is being
built; when two fit (a mobile app with its own API), take the one the user mostly works on and
add the other's required diagrams.

| projectType | signals |
|---|---|
| `web-app` | browser UI + backend in one deployable or a modular monolith (Next.js, Rails, Django, Spring MVC, Laravel) |
| `microservices` | several independently deployed services, a gateway, a broker or event bus; NFRs about independent scaling/teams |
| `mobile-app` | iOS/Android/Flutter/React Native client (usually with a backend it talks to) |
| `desktop-app` | Electron, WPF, Qt, SwiftUI/AppKit, Tauri |
| `api-service` | backend/API only, consumed by other teams or third parties |
| `library` | library, SDK, framework, package published for others to import |
| `cli-tool` | command-line program or developer tool |
| `data-pipeline` | ETL/ELT, streaming, analytics, ML training/inference pipelines |
| `serverless` | mostly functions + managed services (Lambda, Cloud Functions, Azure Functions) |
| `embedded-iot` | firmware, devices, gateways, telemetry to a cloud |
| `fpga` | FPGA / ASIC designs: Verilog, SystemVerilog or VHDL RTL, IP cores, HLS kernels, Vivado `.xpr` / Quartus `.qpf` projects |
| `ml-model` | training and serving machine-learning models (PyTorch, TensorFlow / Keras, scikit-learn, JAX), notebooks, model registries; a pipeline that mainly moves data stays `data-pipeline` |
| `game` | game client and optionally game servers |
| `other` | none of the above (set `projectTypeLabel`) |

## 2. Base selection

R = required, O = optional (add when the trigger in section 3 applies or the user asks),
— = not useful for this type.

| diagram (kind) | web-app | microservices | mobile-app | desktop-app | api-service | library | cli-tool | data-pipeline | serverless | embedded-iot | fpga | ml-model | game |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| High-level architecture (`high-level`) | R | R | R | R | O | — | — | R | R | O | — | R | R |
| C4 context (`c4-context`) | R | R | R | R | R | O | O | O | R | O | O | O | O |
| C4 container (`c4-container`) | R | R | R | O | R | — | — | R | R | — | — | R | — |
| C4 component (`c4-component`) | O | O | O | O | R | — | — | — | — | — | — | O | — |
| Microservice architecture (`microservice`) | — | R | — | — | O | — | — | O | O | — | — | — | O |
| Data flow (`dataflow`) | O | O | O | — | O | — | — | R | O | R | R | R | — |
| Class (`uml-class`) | R | O | O | R | O | R | O | — | — | O | — | O | R |
| Package (`uml-package`) | O | — | O | R | O | R | R | O | — | O | O | O | O |
| Component (`uml-component`) | O | O | O | R | O | O | O | O | — | R | O | O | R |
| Deployment (`uml-deployment`) | R | R | O | O | R | — | — | R | R | R | O | R | O |
| Use case (`uml-usecase`) | R | R | R | R | O | — | O | — | O | O | — | O | O |
| Sequence (`uml-sequence`) | R | R | R | R | R | R | O | O | R | R | R | O | O |
| Activity (`uml-activity`) | O | O | O | O | O | O | R | R | O | O | O | R | O |
| State machine (`uml-state`) | O | O | R | O | O | O | O | — | O | R | R | — | R |
| ERD (`erd`, by cosmo-erd) | R* | O | O | O | R* | — | — | O | O | — | — | O | — |
| Model architecture (`nn-architecture`) | — | — | — | — | — | — | — | O | — | O | — | R | O |
| Embedded schematic (`hw-schematic`) | — | — | — | — | — | — | — | — | — | R | O | — | — |
| FPGA block diagram (`fpga-block`) | — | — | — | — | — | — | — | — | — | O | R | — | — |

\* only when the project keeps data of its own: a relational database, else the entities it stores in files,
a document store or the browser.

Notes per type:
- **web-app / api-service:** sequence diagrams for the 2–3 most important flows (with the
  main failure path); the ERD carries the data model.
- **microservices:** the `microservice` diagram is the map; one sequence per cross-service flow
  including failure/compensation (saga); an ERD per service only when asked.
- **mobile-app:** state machine for the app/session or offline-sync lifecycle; the backend
  appears as containers.
- **desktop-app / library / cli-tool:** the package diagram shows the module structure and its
  dependency direction; library class diagrams cover the public API only.
- **data-pipeline:** DFD level 0 (context) and level 1 (main stages); activity diagram for the
  orchestration DAG; deployment for schedulers, clusters and storage.
- **embedded-iot:** the board's system-level schematic (`hw-schematic`,
  `diagrams/hw-<board>.cosmo.json`, rule 24 in `hardware-diagrams.md`: MCU / SoC, sensors, actuators, power
  tree, buses with addresses, debug header; not a replacement for the EDA schematic), state machine
  of the device firmware, the firmware modules as a component diagram, deployment of device →
  gateway → cloud, DFD with the trust boundaries between device, network and cloud. A device with
  an FPGA on it adds its `fpga-block`.
- **fpga:** the block diagram (`fpga-block`, `diagrams/fpga-<design>.cosmo.json`, rule 25 in
  `hardware-diagrams.md`: modules, IP cores, HLS kernels, processor system, AXI / AXI-Stream / Avalon links with
  widths, clock and reset nets, clock domains as frames, clock-domain crossings with their
  synchronisers), a state machine per control FSM, sequence diagrams of bus handshakes and DMA
  transfers, a DFD of the data path; the board around the FPGA as a `hw-schematic` when the
  project owns the board; deployment only for the board / SoC partitioning. A component diagram
  is optional (the block diagram replaces it).
- **ml-model:** DFD of data → features → training → model registry → serving, an activity
  diagram of the training pipeline, deployment of training and inference (GPU nodes, model
  store, serving endpoint); the containers when the model is served behind an API. Every
  building block carries `data.mlRole` and, when chosen, `data.tech` (rule 22 in `diagram-architecture.md`).
  The inside of each trained model is a model architecture diagram (`nn-architecture`,
  `diagrams/model-<name>.cosmo.json`): layers, repeated blocks, residual links, shapes and
  parameter counts for neural networks, the steps of the `Pipeline` / `ColumnTransformer` for
  classic ML (rule 23 in `model-architecture.md`). `data-pipeline`, `embedded-iot`
  (on-device inference) and `game` projects add it when they train or ship their own model.
- **game:** state machine for game/scene flow, class or component diagram for the
  entity/system model, deployment only for online/multiplayer.

## 3. Traits that add diagrams

| trait | adds (as required) |
|---|---|
| `personal-data` (KVKK/GDPR, health, children) | `dataflow` with trust boundaries — cosmo-security builds the STRIDE threat model on it |
| `payments` | `dataflow` + a `uml-sequence` of the payment flow with its failure path |
| `relational-db` | `erd` (cosmo-erd) |
| `event-driven` | `microservice` view (or a `high-level` with publish edges) + async `uml-sequence` |
| `multi-environment` | `uml-deployment` |
| `complex-lifecycle` (orders, subscriptions, tickets) | `uml-state` per such entity |
| `complex-workflow` (approvals, onboarding, refunds) | `uml-activity` per workflow |
| `public-api` | `c4-component` of the API container + sequences of the main endpoints |
| `multi-tenant` | `high-level` or `uml-deployment` showing tenant isolation |
| `offline-sync` | `uml-state` of the sync lifecycle + `uml-sequence` of conflict handling |
| `realtime` | `uml-sequence` of the realtime channel (WebSocket, WebRTC) |
| `cloud-hosted` (the system, or its backend, is deployed to AWS, Azure, Google Cloud, OCI, Huawei Cloud, Alibaba Cloud or a private cloud; IaC such as `*.tf`, `*.bicep`, `cdk.json`, `Pulumi.yaml` exists; or an NFR names a provider or region) | one cloud diagram per provider, `high-level` with nested account › region › VPC › subnet frames, by cosmo-cloudarch (`diagrams/cloud-<provider>.cosmo.json`); `uml-deployment` stays the runtime view (cosmo-cicd) |

`cloud-hosted` applies to most `web-app`, `microservices`, `api-service`, `serverless` and
`data-pipeline` projects and to the backend of `mobile-app`, `embedded-iot` and online `game`
projects; it does not apply to libraries, CLIs or desktop apps without a backend, or to
systems that only run on hardware the customer operates (then use `uml-deployment`). When the
provider is not decided yet, draw the likely one and say that cosmo-cloudarch confirms it.

## 4. Owners and file names

| kind | skill | file |
|---|---|---|
| `high-level` | cosmo-architecture | `diagrams/high-level.cosmo.json` |
| `c4-context`, `c4-container` | cosmo-architecture | `diagrams/system-context.cosmo.json`, `diagrams/containers.cosmo.json` |
| `c4-component` | cosmo-architecture | `diagrams/<container>-components.cosmo.json` |
| `microservice` | cosmo-architecture | `diagrams/microservices.cosmo.json` |
| `dataflow` | cosmo-architecture | `diagrams/<system>-dfd-0.cosmo.json`, `diagrams/<system>-dfd-1.cosmo.json` |
| `uml-deployment` | cosmo-architecture (first version), later cosmo-cicd | `diagrams/deployment.cosmo.json` |
| `high-level` (cloud, trait `cloud-hosted`) | cosmo-cloudarch | `diagrams/cloud-<provider>.cosmo.json` (`cloud-multi.cosmo.json` for a multi-cloud / hybrid overview) |
| `uml-class` | cosmo-uml | `diagrams/<area>-classes.cosmo.json` |
| `uml-package` | cosmo-uml | `diagrams/packages.cosmo.json` |
| `uml-component` | cosmo-uml | `diagrams/<area>-components.cosmo.json` |
| `uml-usecase` | cosmo-uml | `diagrams/usecases.cosmo.json` |
| `uml-sequence` | cosmo-uml | `diagrams/<flow>-sequence.cosmo.json` |
| `uml-activity` | cosmo-uml | `diagrams/<process>-activity.cosmo.json` |
| `uml-state` | cosmo-uml | `diagrams/<thing>-states.cosmo.json` |
| `erd` | cosmo-erd | `diagrams/<area>-erd.cosmo.json` |
| `nn-architecture` | cosmo-architecture (from code: cosmo-analyze) | `diagrams/model-<name>.cosmo.json` |
| `hw-schematic` | cosmo-architecture (from KiCad / CubeMX / devicetree files: cosmo-analyze) | `diagrams/hw-<board>.cosmo.json` |
| `fpga-block` | cosmo-architecture (from RTL / block designs: cosmo-analyze) | `diagrams/fpga-<design>.cosmo.json` |

If a diagram of the same kind and subject already exists (in `diagrams/` or `.cosmo/diagrams/`),
update it instead of creating another.
