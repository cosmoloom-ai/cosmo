---
name: cosmo-cicd
description: "Create or update the project's CI/CD pipeline for its forge (GitHub Actions, GitLab CI, Azure Pipelines) matched to its real languages: install, lint, test, build, audit, deploy per environment, plus docs/cicd.md and a deployment diagram. Use when the user asks for CI, CD, a pipeline or deployment environments."
references: diagram-format, diagram-uml
metadata:
  short-description: set up or fix build, test and deploy pipelines
---

# cosmo-cicd

Outputs:
- the pipeline file for the project's forge (below);
- `docs/cicd.md` — stages, environments, secrets (names only), how to release and roll back;
- `diagrams/deployment.cosmo.json` (kind `uml-deployment`) — where each artifact runs
  (`references/diagram-format.md`, and rule 6 in `references/diagram-uml.md`; read them only when
  you draw it).

## Steps

1. **Context.** Read `docs/architecture.md` (containers, hosting, decisions), `docs/standards.md`
   (checks it requires), `docs/security.md` (audit tools that worked), `.cosmo/requirements.json`
   (availability and deployment requirements), the container diagram, and an existing
   `docs/cicd.md` / deployment diagram.
2. **Detect the forge** with `git remote get-url origin`: `github.com` → `.github/workflows/ci.yml`;
   GitLab → `.gitlab-ci.yml`; `dev.azure.com` → `azure-pipelines.yml`; none or other → ask the user
   (`cosmo ask --wait`), or assume GitHub Actions and say so.
3. **Read the real project** — never write a generic pipeline: manifests and lockfiles per folder
   (which package manager), workspaces, runtime versions (`.nvmrc`, `.python-version`, `go`
   directive, `rust-toolchain`, `global.json`), the scripts that already exist (`lint`, `test`,
   `build`, Makefile targets) — call them instead of inventing commands — and Dockerfiles, compose,
   IaC and hosting config.
4. **Existing pipeline?** Update it in place: keep job names, triggers, secrets, environments and
   custom steps; add what is missing; never delete a pipeline file or job unless the user asks.
5. **Stages**, skipping only what does not apply: install (frozen lockfile, cache keyed on the
   lockfile) → lint (what the project configured) → test (the project's tests; a coverage threshold
   only if a requirement or standard sets one) → build (artefact upload) → security (dependency
   audit, SAST such as CodeQL or `semgrep ci`, secret scanning) → package (images tagged with the
   commit SHA and version) → deploy (one job per environment; staging automatically from the
   default branch, production on version tags with the forge's manual approval).
   Pull requests run install → security; least privilege (`permissions: contents: read`, widened
   per job); cancel superseded PR runs, never a running production deploy; timeouts on every job.
6. **Secrets** only through the forge's secret store; prefer OIDC to cloud providers over
   long-lived keys. Never write a secret value anywhere; list the secret **names** in
   `docs/cicd.md` for the user to create.
7. **Pin versions:** actions to a full commit SHA with the version in a comment (or an exact tag,
   noted for SHA-pinning), images to exact tags.
8. **Deployment diagram:** a `node` per execution environment that matters (prod cluster, staging,
   CDN, the user's device) with `data.technology`; an `artifact` per deployable the pipeline
   builds, `dependency` edge artifact → node labelled "deploy"; databases, queues and external
   systems with the same names as in the container diagram; controls in `data.security`. Keep ids
   and positions when updating.
9. Write `docs/cicd.md` (forge, stages table, environments table, required secret names, caching,
   release and rollback, open gaps), validate what you can (`actionlint` if installed, otherwise
   parse the YAML), and report with `cosmo done`: files written or changed, assumptions, secrets
   the user must create.

## Rules

- Match the project; with no code yet, write the pipeline for the planned stack and mark the
  commands to confirm.
- Production deploys go through the forge's approval; never auto-deploy to production from a pull
  request.
- Do not push, create tags, change forge settings or create secrets; tell the user what to set up.
- Do not change application code or dependencies here.
