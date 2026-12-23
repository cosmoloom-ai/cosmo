# UML diagrams (rules 6–9 and 16)

What these kinds need beyond `diagram-format.md`.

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
16. **Package diagrams (`uml-package`):** `package` nodes are packages, modules, namespaces or
    layers (`data.stereotype`: "layer", "subsystem", "module"). A package either lists its main
    contents as text in `data.elements` ("OrderService", "OrderRepository"), or contains
    `class`/`interface`/`package` nodes through `data.contains`. `import` (public import),
    `merge` and `dependency` point from the dependent package to the one it uses; keep the
    dependency graph acyclic and pointing toward the domain (P-COH, P-DIP, P-LAYER).
