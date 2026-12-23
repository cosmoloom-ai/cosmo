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
6. **Deployment diagrams (`uml-deployment`):** a `node` is an execution environment
   (server, VM, Kubernetes cluster/namespace, serverless runtime, device, browser) with
   `data.technology` ("AWS ECS Fargate", "Ubuntu 24.04 VM"); an `artifact` is something
   deployable (container image, JS bundle, binary, migration bundle) with
   `data.technology` ("OCI image", "static bundle") and its version or tag in
   `description`. Name environments in the `title` or node labels (prod, staging).
7. **Sequence diagrams (`uml-sequence`):** the order of `nodes` in the file is the
   left-to-right order of lifelines, so list the initiating `actor` first. Every edge is
   a `message` from sender (`source`) to receiver (`target`; a `reply` goes back to the
   caller) whose `label` is the call or signal text ("POST /orders", "validate()") and whose `data.order` is a 1-based integer, required and unique, giving the
   top-to-bottom order. `data.messageType` is `sync` (default), `async`, `reply` or
   `create`. A message inside a combined fragment carries `data.fragment` ("alt [payment ok]", "else",
   "loop [each item]", "opt", "par"); consecutive messages with the
   same fragment string form one box. `data.guard` holds a condition on a single message.
   Self-messages (`source` = `target`) are allowed.
8. **Use case diagrams (`uml-usecase`):** one `system` node is the system boundary;
   `usecase` labels are verb phrases ("Place order"). `association` links an actor to a
   use case; `include` points from the base use case to the included one; `extend` points
   from the extending use case to the base one (condition in `label`); `inheritance`
   points from a specialised actor to the general one.
9. **Activity diagrams (`uml-activity`):** exactly one `initial`; `action` nodes are
   verb phrases; `decision`/`merge` open and close branches, `fork`/`join` open and close
   parallel flows; `flow` edges carry the branch condition in `data.guard` ("[amount > 1000]").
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
16. **Package diagrams (`uml-package`):** `package` nodes are packages, modules, namespaces or
    layers (`data.stereotype`: "layer", "subsystem", "module"). A package either lists its main
    contents as text in `data.elements` ("OrderService", "OrderRepository"), or contains
    `class`/`interface`/`package` nodes through `data.contains`. `import` (public import),
    `merge` and `dependency` point from the dependent package to the one it uses; keep the
    dependency graph acyclic and pointing toward the domain (P-COH, P-DIP, P-LAYER).
17. **Microservice diagrams (`microservice`):** one `service` per deployable service with
    `data.technology` and 1–3 `data.responsibilities` (its bounded context); each service owns its
    `database` (`uses` edge, no shared databases between services — say so in `description`
    when an exception is intended). `client` (`data.platform` web|mobile) → `api-gateway` →
    services with `request` edges (synchronous call, protocol in `data.technology`: "REST/JSON",
    "gRPC"). Asynchronous events: the producer `publish`es to a `broker` (Kafka, RabbitMQ… with
    its topics in `data.elements`) or to a `queue`, consumers `subscribe` (edge from the
    consumer to the broker/queue), the edge `label` is the event name ("OrderPlaced").
    `external-system`s for third parties, `zone`s for clusters/regions/VPCs when useful.
18. **Data flow diagrams (`dataflow`):** `external-entity` (people/systems outside the scope),
    `process` (verb phrase, `data.number` "1", "2", "2.1" for decomposition), `datastore`
    (`data.number` "D1", "D2"), `trust-boundary` frames around what shares one trust level
    (browser, DMZ, internal network, third party). Every `dataflow` edge has a `label` naming the
    data ("Card details", "Order record") and starts or ends at a process: no entity→store,
    store→store or entity→entity flows. Flows that cross a trust boundary are where cosmo-security
    applies STRIDE; put the threats on the process or store in `data.security`. One level per
    file: `<system>-dfd-0.cosmo.json` (context), `<system>-dfd-1.cosmo.json` (main processes).
19. **High-level architecture (`high-level`):** the one-page picture for non-specialists:
    `zone` frames for layers or places (Clients, Application, Data, External services,
    or a cloud account/region with `data.technology` "AWS eu-central-1"), the main building blocks
    inside them and the few important connections. At most ~15 boxes; details go to C4 and
    the other views.
20. **Code links (`data.code`):** on nodes that are implemented by code (classes, components,
    services, packages, processes, entities, containers) list the workspace-relative files or
    globs that implement them: `["src/orders/**"]`, `["src/orders/order.service.ts"]`. Keep
    them accurate when code moves: agents use them to find the diagrams to update when they
    change code.
21. **Cloud architecture (`high-level`, file `diagrams/cloud-<provider>.cosmo.json`, owner
    cosmo-cloudarch):** a `high-level` diagram of where the system runs in one or more clouds.
    Nested `zone` frames carry `data.provider` (`aws`, `azure`, `gcp`, `oci`, `huawei`,
    `alibaba`, `on-prem`, `other`) and `data.scope`: `account` (AWS account, Azure
    subscription, GCP project, OCI compartment…) › `region` (with `data.region`, the provider's
    region id) › `vpc` (VPC / VNet / VCN) › `subnet` (`data.exposure`: `public`, `private`,
    `isolated`); `edge`/`cloud` for global services, `on-prem` for own data centres. Managed
    services are `service`, `database` (also object/file storage and caches), `queue` (also
    streams and event buses) or `api-gateway` (also L7 load balancers) nodes with
    `data.provider`, `data.service` (the official product name from `cloud-services.md`),
    `data.category` and, when sized, `data.tier` / `data.sku`. Edges: `request` (sync call),
    `publish` (event), `dataflow` (data crossing a trust boundary, labelled with the data),
    `uses` (KMS, secrets, logs). Subnet and account frames are the trust boundaries: put their
    controls (security groups, NSGs, guardrail policies) in the frame's `data.security`. Up to
    ~30 boxes (rule 19's 15-box limit is for the one-page overview). Omit positions for
    new nodes (rule 2): Cosmo fits the nested frames around their members. Keep existing positions
    when updating.
22. **Icons and AI / ML building blocks (optional, additive):** Cosmo draws a node's icon from
    the vendor's official icon pack the user imported (cloud nodes: matched by `data.provider` +
    `data.service`) or from its technology logos (`data.tech`). Write `data.icon` only when you
    know the icon's exact file stem in the vendor pack (`"Arch_Amazon-EC2_64"`,
    `"10023-icon-service-Kubernetes-Services"`); it wins over the name match. Never invent stems.
    In AI / ML architecture diagrams (`high-level` or `microservice`, project type `ml-model`)
    give each building block `data.mlRole` — `dataset`, `feature-store`, `training`,
    `model-registry`, `model`, `inference`, `monitoring`, `vector-db`, `llm`, `prompt`,
    `embedding`, `pipeline`, `notebook`, `experiment-tracking`, `labeling`, `agent` — and, when a
    concrete product is chosen, `data.tech` with its usual name (`"PyTorch"`, `"TensorFlow
    Serving"`, `"scikit-learn"`, `"MLflow"`, `"Weights & Biases"`, `"Ray Serve"`, `"Qdrant"`,
    `"pgvector"`, `"Jupyter"`, `"LangChain"`). `data.technology` keeps the version / runtime detail
    (`"PyTorch 2.5, CUDA 12"`). A node with a role but no logo gets a neutral role icon.
23. **Model architecture (`nn-architecture`, file `diagrams/model-<name>.cosmo.json`, owner
    cosmo-architecture; how to read it from code: `model-architecture.md`):** the inside of one
    trained model, drawn top to bottom from the input to the output.
    - `layer`: one layer, operation or pipeline step. `data.layer` is its type as the framework
      names it (`"Conv2d"`, `"Dense"`, `"MultiheadAttention"`, `"Add"`, `"StandardScaler"`; a
      custom module keeps its class name), `label` its name in the code (`"conv1"`,
      `"encoder.layers.0.self_attn"`). `data.params` holds the key hyper-parameters as written
      (`{"out_channels": 64, "kernel_size": 3, "stride": 2}`), scalars only — write a tuple as a
      string (`"(3, 3)"`). `data.outShape` is the output shape with the batch as `B` (PyTorch) or
      `None` (Keras): `"[B, 64, 56, 56]"`, `"(None, 128)"`. `data.paramCount` is the number of
      parameters of that layer. Start with an `Input` layer and end with the layer that produces
      the model's output.
    - `block`: a group of layers stacked `data.repeat` times (a ResNet stage, a Transformer
      encoder layer ×12). As a frame it lists its layers in `data.contains` and they are drawn
      once; `data.paramCount` is then the count of **one** repetition. A `block` without
      `data.contains` is drawn collapsed, as one box (use it for big models: a 24-layer
      Transformer is one `TransformerEncoderLayer` block with `"repeat": 24`). `data.repeat` is a
      whole number, or the configuration's name (`"num_layers"`, `"N"`) when the code reads it
      from configuration.
    - Edges: `forward` is the main path of the tensor (the order `forward()` / the functional API
      calls the layers); `skip` is a residual / skip connection, from the layer whose output is
      added (for a repeated block: the layer just before the block) to the `Add` / `Concat`
      layer that merges it; `attention` is a link that feeds keys / values from elsewhere (the
      encoder output into a decoder's cross-attention). An edge `label` may name the tensor or
      its shape. Edges connect layers, never a `block` frame.
    - The top-level `model` object summarises the model: `tech` (framework: `"PyTorch"`,
      `"Keras"`, `"TensorFlow"`, `"JAX"`, `"Flax"`, `"scikit-learn"`; Cosmo shows its logo),
      `task`, `inputShape`, `outputShape`, `totalParams`, `trainableParams`, `flops` and `source`
      (`code`: read from the code; `summary`: from a pasted torchinfo / `model.summary()` text;
      `design`: planned, not coded yet).
    - **Never guess.** Write a shape or a count only when it follows from the code (the
      constructor arguments and the input shape the code states) or from a summary the user gave.
      Otherwise write `null`, which Cosmo shows as "unknown" — a wrong number is worse than an
      unknown one. Leave out what does not apply (`paramCount` of a scikit-learn step).
    - **Classic ML pipelines** use the same kind: every step of a scikit-learn `Pipeline` is a
      `layer` (`data.layer` = estimator / transformer class, `data.params` = its key
      hyper-parameters, `label` = the step name); a `ColumnTransformer` or `FeatureUnion` is a
      `block` frame whose branches run in parallel (each branch a `layer`, or a nested `block`
      with `data.layer` `"Pipeline"`, with its columns in `data.params.columns`); `forward` edges
      fan out from the input to the branches and join at the next step.
    - Positions: omit them (rule 2); Cosmo lays the layers out top to bottom with residual links
      curving beside them. At most ~40 boxes: collapse repeated blocks rather than drawing every
      repetition.
24. **Embedded schematic (`hw-schematic`, file `diagrams/hw-<board>.cosmo.json`, owner
    cosmo-architecture; how to read it from KiCad / CubeMX / devicetree files: `hardware-diagrams.md`):**
    the system-level schematic of one board, for design and review. It is **not a replacement for the
    EDA schematic**: no passives (R, C, L, ferrites, test points) unless they matter to the design
    (then a `part` with `data.part` `passive` standing for the group), no footprints, no layout.
    - `part`: one component. `data.part` is its kind — `mcu`, `soc`, `fpga`, `sensor`, `actuator`,
      `regulator`, `pmic`, `battery`, `connector`, `crystal`, `memory`, `transceiver`, `protection`,
      `passive`, `debug`, `display`, `other` (Cosmo draws a neutral icon per kind; no vendor logos).
      `data.partNumber` (`"STM32L432KC"`) and `data.package` (`"UFQFPN-32"`) as written in the BOM or
      schematic; `data.voltage` on a regulator (its output). `label` says what the part does
      ("Controller", "3.3 V LDO"); a reference designator may lead it ("U3 Environment sensor").
    - `data.pins`: `{ "name", "number"?, "dir", "net"? }` with `dir` `in`, `out`, `io`, `power`
      (a supply input), `gnd`, `analog`. Cosmo draws them as stubs: power on top, ground below,
      inputs and analog pins left, outputs right, io balanced. A regulator's or charger's output
      pin is `out`, so the rail leaves to the right. One pin may stand for a peripheral bus
      (`"I2C1"`, `"SPI1"`, `"SWD"`) — a block-level drawing does not need SDA and SCL separately.
    - Edges are `net`s: `data.net` (the net's name: `"+3V3"`, `"I2C1"`, `"RADIO_IRQ"`), `data.bus`
      (`I2C`, `SPI`, `UART`, `CAN`, `USB`, `I2S`, `SDIO`, `Ethernet`, `GPIO`, `ADC`, `PWM`,
      `SWD/JTAG`, `clock`, `RF`, `power`, `other`), `data.address` (I2C address `"0x76"`, chip select
      `"CS: PA4"`), `data.voltage` on power nets, and `data.sourcePin` / `data.targetPin` naming the
      pins the net joins (they must be in the parts' `data.pins`; without them the edge ends on the
      box). Direction: power from the source (connector, battery, regulator) to the load; signals
      from the controller to the peripheral, an interrupt or a sensor output from the peripheral to
      the controller. Ground nets are pins only, never edges. The edge label is built from net, bus,
      address and voltage ("I2C1 SDA/SCL @0x76"); write `label` only to override it.
    - Frames: `zone`s with `data.scope` `board`, `power-domain` (with `data.voltage`), `shield`
      (RF can, isolated area) or `subsystem` (a hierarchical sheet). A rail may end at a
      power-domain frame (`bus` `power`): it supplies everything inside — the power tree then reads
      source → regulator → domain. Other nets connect parts.
    - **Never guess:** a part number, package, voltage or pin number the documents and files do
      not state is `null` (shown as "?"). Positions: omit them; Cosmo lays the board out left to
      right with the power sources first.
25. **FPGA block diagram (`fpga-block`, file `diagrams/fpga-<design>.cosmo.json`, owner
    cosmo-architecture; reading RTL, Vivado / Quartus block designs and HLS: `hardware-diagrams.md`):**
    the blocks of one FPGA design and how they connect, signals flowing left to right.
    - `ip`: a module, IP core, HLS kernel, processor system, memory, clocking block or I/O block.
      `data.ipType` — `module` (own RTL), `ip` (vendor or third-party core), `hls`, `processor`
      (Zynq PS, MicroBlaze, Nios V, a RISC-V core), `memory` (BRAM, FIFO, DDR controller),
      `clocking` (PLL, MMCM, clock wizard), `io`, `interconnect`, `dma`, `other`;
      `data.vendorIp` (`"axi_dma"`, `"clk_wiz"`, `"xilinx.com:ip:axi_dma:7.1"`), `data.params` (key
      generics / parameters as written), `data.clockDomain` (the clock it runs on). `label` is the
      instance's role or name ("AXI DMA", `"u_dma"`); `description` may name the module.
    - `data.ports`: `{ "name", "dir", "width"?, "iface"?, "clock"?, "reset"? }` — `dir` `in`,
      `out`, `inout`; an interface is **one** port (`"S_AXI_LITE"`, `"m_axis"`) with `iface`
      `AXI4`, `AXI4-Lite`, `AXI4-Stream`, `Avalon-MM`, `Avalon-ST`, `Wishbone`, `APB` or `native`,
      where `out` is the master and `in` the slave; clock and reset inputs / outputs have `iface`
      `clock` / `reset`. `width` in bits, a parameter name (`"DATA_W"`), or `null`. Cosmo draws
      inputs, slaves, clocks and resets on the left and outputs and masters on the right.
    - Edges: `signal` (data path or control: `data.iface`, `data.width`, `data.net`,
      `data.address` for a memory-mapped base address), `clock` (`data.clockDomain`,
      `data.frequency` `"100 MHz"`; drawn dashed in the domain's colour) and `reset` (dotted).
      `data.sourcePin` / `data.targetPin` name the ports. A `clock` or `reset` edge may end at a
      clock-domain frame: it drives every block inside.
    - Frames: `zone`s with `data.scope` `clock-domain` (`data.clockDomain`, `data.frequency`) or
      `subsystem` (hierarchy: top → subsystems). A block's clock domain is its own
      `data.clockDomain` or that of the frame around it.
    - **Clock-domain crossings (P-FPGA-CDC):** a `signal` between two blocks of different clock
      domains is a crossing. Write the synchroniser in `data.cdc` (`"async FIFO"`, `"2FF"`,
      `"handshake"`, `"SmartConnect clock converter"`); Cosmo draws synchronised crossings green and
      crossings without `data.cdc` red, and they belong in the design review.
    - **Never guess:** a frequency, width or IP version the sources do not state is `null`.
      Positions: omit them; Cosmo lays the design out left to right with clocking first.
