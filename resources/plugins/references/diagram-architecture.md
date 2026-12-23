# Architecture diagrams (rules 17–19, 21 and 22)

What these kinds need beyond `diagram-format.md`.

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
