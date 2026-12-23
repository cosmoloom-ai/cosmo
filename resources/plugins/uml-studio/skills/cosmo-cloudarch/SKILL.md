---
name: cosmo-cloudarch
description: "Design or document the cloud architecture of a workspace for AWS, Azure, Google Cloud, OCI, Huawei Cloud, Alibaba Cloud, multi-cloud or hybrid, or extract it from infrastructure as code: a cloud diagram per provider and docs/cloud-architecture.md. Use when the user asks for a cloud design, landing zone, VPC layout, cloud migration or a cloud diagram."
references: diagram-format, diagram-architecture, cloud-services
metadata:
  short-description: draw a cloud architecture
---

# cosmo-cloudarch

Outputs:
- `diagrams/cloud-<provider>.cosmo.json` (kind `high-level`, rule 21 in
  `references/diagram-architecture.md`), one per provider and, when environments really differ, per environment
  (`cloud-aws-staging.cosmo.json`); a multi-cloud or hybrid overview is `cloud-multi.cosmo.json`;
- `docs/cloud-architecture.md` (structure below);
- decisions (ADRs) appended to `docs/architecture.md`, continuing its numbering.

Read `references/diagram-format.md`, rules 19, 21 and 22 in `references/diagram-architecture.md`,
and `references/cloud-services.md` before writing.

**This skill designs and documents.** It does not create cloud resources, run `terraform apply`,
`cdk deploy`, `az deployment`, `pulumi up` or any cloud command that changes or bills something,
or log in to a cloud account; it writes infrastructure code only when the user asks. Read-only
commands on local files (`terraform validate` without a backend, `bicep build`) are fine.

## Mode

- **design** — no infrastructure code, or the user wants a new or target architecture: derive it
  from the requirements, `docs/architecture.md` and the container diagram.
- **extract** — infrastructure code exists and no new design was asked for: draw the as-is
  picture from it, then list gaps as recommendations; do not silently "improve" the as-is
  picture. A migration plan is a second file (`cloud-aws-target.cosmo.json`).

## Steps

1. **Context.** Read `.cosmo/requirements.json` (availability, performance, data residency,
   budget), `docs/standards.md`, `docs/architecture.md`, `docs/security.md`, `docs/cicd.md`, the
   deployment and container diagrams, and an existing `docs/cloud-architecture.md` /
   `diagrams/cloud-*.cosmo.json` (then **update**: keep ids, positions and ADR numbers).
2. **Provider choice.** Use the providers the user named. Otherwise recommend one with a short
   comparison (regions that satisfy data residency, services the architecture needs, the team's
   existing contracts and identity provider, price for the expected load, compliance
   attestations) and ask before committing a project to it (`cosmo ask --wait`). Multi-cloud only
   when a requirement demands it.
3. **Extract from infrastructure code** (extract mode; `cloud-services.md` → resource types):
   accounts and regions → frames; VPC / VNet / VCN → frame; subnets → frames (public, private or
   isolated by their routes); compute, data, queues, gateways → nodes with `data.service`; security
   groups, NSGs and IAM policies → `data.security`; references between resources → edges; the
   file of each element in `data.code`. Unresolvable variables stay as written
   ("variable: var.db_instance_class"). **Never copy secrets, keys, connection strings or state
   contents.**
4. **Map the architecture to services:** for every container, store, queue and gateway pick the
   managed service from `cloud-services.md` with the reason and the size (`data.tier`, `data.sku`).
   Official names only; a ⚠ name stays marked "to be verified".
5. **Network:** one account per environment (production separate), one region unless HA/DR or
   residency needs two, non-overlapping CIDRs, subnets per tier and zone — public (load balancer,
   NAT), private (application), isolated (data). Ingress through CDN/WAF → load balancer or API
   gateway; egress through NAT or a firewall; managed services through private endpoints; hybrid
   through VPN or a dedicated link.
6. **Identity and keys:** people through SSO with MFA; workloads through their own role or managed
   identity with least privilege; CI/CD through OIDC federation; customer-managed keys for personal
   data; secrets in the secrets service, rotated; TLS 1.2+ and encryption at rest; audit trail in
   a separate account or immutable bucket.
7. **Availability and DR:** RTO and RPO from the requirements and the matching pattern (backup and
   restore, pilot light, warm standby, active-active); multi-AZ data stores in production;
   point-in-time recovery; a restore test in the runbook; remaining single points of failure.
8. **Cost:** never invent prices. List the cost drivers per service and the sizing assumptions,
   name the provider's pricing calculator, and the controls (tags, budgets and alerts, autoscaling
   limits, storage lifecycle).
9. **Well-architected review** against the provider's framework, one row per pillar: status,
   evidence, action.
10. **Infrastructure code recommendation:** Terraform or OpenTofu by default; Bicep for Azure-only
    teams; AWS CDK for AWS-only TypeScript or Python teams; Pulumi for a general-purpose language
    across clouds. Remote state with locking, one state per environment, policy as code, drift
    detection in CI.
11. **Diagram** (rule 21): `zone` frames nested account › region (`data.region`) › VPC › subnet
    (`data.exposure`), each with `data.provider` and `data.scope`; global services in an `edge` or
    `cloud` frame, on-premises in `on-prem`; managed services as `service`, `database`, `queue` or
    `api-gateway` with `data.provider`, `data.service` (official name), `data.category` and size;
    `request`, `publish`, `dataflow` and `uses` edges; controls in `data.security`. Cosmo shows the
    provider's icon from the icon pack the user imported, matched by provider and service name —
    write the official name exactly; set `data.icon` only when you know the pack's file stem.
    Omit positions for new nodes; at most ~30 boxes per file.
12. Write `docs/cloud-architecture.md` and the ADRs (provider, region and residency, single or
    multi-region, Kubernetes or serverless containers, database service, infrastructure tool), and
    report with `cosmo done`: providers and why, regions, files written, open decisions, items to
    verify.

## Document structure (`docs/cloud-architecture.md`)

```markdown
# Cloud architecture

> Sources: … · Provider: … · Mode: design | extracted from … · Updated: <YYYY-MM-DD>

## Summary
## Provider choice            (comparison of the candidates; decision ADR-n)
## Regions and data residency (region ids, what data lives where, transfer basis)
## Service mapping            | Element (containers#id) | Service | Category | Size | Why | Alternative |
## Network                    (CIDR plan, subnets, ingress / egress, private endpoints, hybrid, DNS)
## Identity and access        | Identity | Role / policy | Permissions | Why |
## Keys, secrets, encryption
## Availability and disaster recovery | Component | Target | RTO | RPO | Pattern | Backup | Test |
## Observability and audit
## Cost approach
## Well-architected review    | Pillar | Status | Evidence | Action |
## Infrastructure code
## Open questions
```

## Rules

- Requirements first: every non-default choice (second region, multi-cloud, premium tier) cites
  the requirement or standard that needs it.
- Never invent region ids, SKUs or prices; keep ⚠ markers until verified.
- Names stay consistent with `docs/architecture.md`, the container diagram and `docs/cicd.md`.
- Merge `data.security` and `data.standards` entries other skills wrote; never drop them.
- Do not change application code, the CI/CD pipeline or other skills' diagrams.
