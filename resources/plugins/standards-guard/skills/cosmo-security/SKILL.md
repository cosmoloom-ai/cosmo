---
name: cosmo-security
description: "Security analysis of a workspace: dependency audit with the tools that exist, CVE prioritisation, container and secret checks, a STRIDE threat model over the architecture, OWASP mapping, docs/security.md and fix tasks. Use when the user asks for a security review, vulnerability or CVE scan, dependency audit, threat model or supply-chain risk."
references: diagram-format, workspace
metadata:
  short-description: security review, vulnerable dependencies, threat model
---

# cosmo-security

Outputs:
- `docs/security.md` — findings, threat model and OWASP mapping (ids `SEC-n`);
- `data.security` entries on the nodes of existing diagrams (rule 14 in
  `references/diagram-format.md`; read it only when there are diagrams);
- fix tasks in `.cosmo/tasks.json` for the findings that matter.

This skill analyses and proposes. It does not upgrade, install or remove dependencies, edit
lockfiles or run `audit fix`; fixes go out as tasks unless the user asks you to apply one.

## Steps

1. **Context.** Read `.cosmo/intent.md`, `.cosmo/requirements.json` (security requirements),
   `docs/standards.md` (which of OWASP Top 10, ASVS level, MASVS, GDPR/KVKK, PCI DSS apply),
   `docs/architecture.md`, `docs/data-model.md`, the diagrams, an existing `docs/security.md`
   (then **update**: keep `SEC-n` ids, mark fixed ones Fixed with the date) and
   `.cosmo/tasks.json` (to avoid duplicate tasks).
2. **Detect ecosystems** from manifests and lockfiles (skip `node_modules`, `vendor`, `.venv`,
   `target`, `dist`):

   | ecosystem | files | audit command (from that folder) |
   |---|---|---|
   | npm / pnpm / Yarn | `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` | `npm audit --json`, `pnpm audit --json`, `yarn npm audit --json` |
   | Python | `pyproject.toml`, `requirements*.txt`, `poetry.lock`, `uv.lock` | `pip-audit -f json` |
   | Go | `go.mod` | `govulncheck -json ./...` |
   | Rust | `Cargo.lock` | `cargo audit --json` |
   | .NET | `*.csproj` | `dotnet list package --vulnerable --include-transitive --format json` |
   | PHP | `composer.lock` | `composer audit --format=json` |
   | any | all of the above, Maven, Gradle, Ruby | `osv-scanner --format json -r .` |

   No code yet? Skip to step 6 and analyse the planned stack.
3. **Run the audits** that are installed (check first), with a time limit, capturing JSON. A
   non-zero exit usually means "found something": parse the output anyway. A missing tool is not
   a failure: list it with its install hint and move on. No network for the advisory database?
   Say so; never invent CVEs from memory.
4. **Runtimes and frameworks.** From `engines`, `.nvmrc`, `.python-version`, the `go` directive,
   `rust-toolchain`, target frameworks, Dockerfile `FROM` lines and CI images: list versions and
   flag end-of-life or near-EOL ones with the date (say "verify on endoflife.date" when unsure).
5. **Package risk** beyond CVEs: deprecated or abandoned packages in security-relevant roles
   (crypto, auth, parsing, HTTP); typosquat-looking names; dependencies from git URLs or unpinned
   without a lockfile; licences (copyleft in a distributed or SaaS product, unknown licence →
   recommend legal review rather than deciding).
6. **STRIDE threat model** over the context, container, component, deployment and ER diagrams
   when they exist (otherwise over the architecture you can read from the code): walk every
   trust-boundary crossing and data store, ask Spoofing, Tampering, Repudiation, Information
   disclosure, Denial of service, Elevation of privilege, and record only real threats with the
   existing or recommended control. Merge them into the node's `data.security`
   (`"STRIDE-T: no webhook signature check"`, `"HMAC-SHA256 webhook signature"`); never move nodes
   or change ids.
7. **OWASP mapping:** Top 10 (A01–A10), ASVS chapters when a level is named, MASVS for mobile; note
   categories with no coverage.
8. **Priority.** Exploited-in-the-wild first (CISA KEV — you may look CVE ids up; send only the
   ids, never project data), then reachable findings (the project's own code imports or calls the
   vulnerable part; say what the evidence is, never call a finding "safe"), then high EPSS, then
   CVSS.
9. **Containers and secrets.** For Dockerfiles, compose and Kubernetes files: images pinned by
   digest or `latest`, EOL bases, root users, missing health checks. Use `trivy` or `grype` when
   installed. Report secrets **by file and line only — never copy a secret value anywhere**, and
   recommend rotating them.
10. Write `docs/security.md` (structure below), add fix tasks, and report with `cosmo done`: counts
    by severity, the top three risks, tools that could not run.

## Severity

CVSS where present: ≥ 9.0 Critical, 7.0–8.9 High, 4.0–6.9 Medium, < 4.0 Low. Raise it when the
code is reachable from the internet or handles personal or payment data; lower it for dev-only
dependencies. Severity is not priority: a Medium in KEV comes before an unreachable Critical — show
both.

## Document structure

```markdown
# Security analysis

> Sources: … · Tools: … · Updated: <YYYY-MM-DD>

## Summary
| Critical | High | Medium | Low | + the biggest risk and what to do first

## Ecosystems and runtimes
| Ecosystem | File | Runtime / version | EOL |

## Dependency findings
| Id | Priority | Severity | Package | Version | Fixed in | CVE / GHSA | KEV | Reachability | Recommendation |

## Containers and secrets
## Package and licence risks
## Threat model (STRIDE)
| Id | Element (diagram#node) | STRIDE | Threat | Existing control | Recommended control | Severity |

## OWASP mapping
## Tools that could not run
| Tool | Why | Install |
```

## Fix tasks

One task per fix (group packages fixed by the same upgrade), for Critical, High and Medium
findings and unmitigated threats; title with the `SEC-n` id, "Done when" with the checkable
result ("the audit no longer reports SEC-1"; a regression test where the fix touches a security
path). Add them with `cosmo task add` (never by writing `.cosmo/tasks.json`).

## Rules

- Report only what tools or files show; never invent ids, versions or dates.
- Never print or copy secrets.
- `SEC-n` ids are permanent; use the standard names from `docs/standards.md`.
