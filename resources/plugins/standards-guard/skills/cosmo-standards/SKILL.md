---
name: cosmo-standards
description: Decide which engineering, security and regulatory standards apply to the project (IEEE/ISO/IEC 29148, 42010, 25010, ISO 27001, OWASP ASVS, WCAG 2.2, GDPR/KVKK, IEC 62304, ISO 26262, PCI DSS…) and write docs/standards.md with obligations and gaps. Use when the user asks about standards, compliance, regulation, certification or audits.
references: workspace
metadata:
  short-description: write or check the project's coding rules
---

# cosmo-standards

Output: `docs/standards.md` — the project's standards baseline: which engineering, security and
regulatory standards apply, what they oblige, and where the project falls short. Other work reads
it: requirements add compliance requirements, diagrams tag elements with `data.standards`, the
security review maps findings to it, tasks close its gaps. This is not the Manifest: the Manifest
holds the engineering rules agents follow while coding; this document records which external
standards the product must meet.

The point is an **honest, tailored** list. A to-do app does not need IEC 62304; a medical device
does. Listing standards that do not apply makes the document useless.

## Steps

1. Read `.cosmo/intent.md`, `.cosmo/requirements.json`, `docs/architecture.md`, `docs/security.md`,
   `docs/cicd.md`, the diagrams, and an existing `docs/standards.md` (then you are **updating**:
   keep `STD-n` / `GAP-n` ids, update statuses). If code exists, skim manifests and CI files for
   evidence (tests, linters, coverage, audits).
2. **Classify the project** and write the facts down, because every decision follows from them:
   personal data and which kind (contact, location, health, biometric, children, financial); where
   the users are (EU/EEA → GDPR, Türkiye → KVKK, elsewhere); payments (does card data touch our
   systems or only a provider's hosted page?); safety-relevant domain (medical, automotive,
   avionics, industrial control, railway); public-facing UI; contractual or certification needs
   (ISO 27001, SOC 2, a customer audit); team size and criticality. An unknown fact that would
   change the answer goes to the open questions with your assumption — or ask the user
   (`cosmo ask --wait`).
3. **Decide applicability** from the catalogue. Each standard gets one status: **Applies**
   (law, contract, certification, or clearly needed), **Applies, tailored** (we follow its intent
   in a lighter form; say what is left out and why), or **Does not apply** (list only when someone
   would reasonably expect it, with the reason).
4. For each standard that applies, map it to the project artefacts that satisfy it and write a
   checklist of concrete obligations a reviewer can tick. Tick `[x]` only with evidence you saw.
5. Every unticked obligation that matters becomes a gap (`GAP-n`) with the action that closes it
   and who can do it (requirements, architecture, security, CI/CD, a task).
6. Write `docs/standards.md` in the workspace language and report with `cosmo done`: applicable
   standards, tailoring decisions, the top gaps, open questions.

## Catalogue

Core software engineering (usually tailored for small teams; in full for regulated or contract
work): ISO/IEC/IEEE 29148 requirements (always) · ISO/IEC/IEEE 42010 architecture description
(always) · IEEE 1016 design description (design documented for others) · ISO/IEC/IEEE 12207
life cycle (process reference; 15288 only with hardware) · ISO/IEC/IEEE 29119 testing (tailored:
strategy for the critical parts) · IEEE 730 quality assurance (contract, regulated, or larger
teams) · IEEE 828 configuration management (git, tags, lockfiles, release notes) · IEEE 1012
verification and validation (safety or mission critical) · ISO/IEC 25010 product quality
(classify non-functional requirements).

Security: OWASP Top 10 (any web app or API) · OWASP ASVS 4.0.x, level L1/L2/L3 (L2 with personal
or financial data) · OWASP MASVS (mobile) · ISO/IEC 27001/27002 (certification or enterprise
customers; otherwise 27002 as a reference) · IEC 62443 (industrial automation, OT).

Domain and regulatory, **only when triggered**: IEC 62304 with ISO 14971 (medical device
software; give the safety class) · ISO 26262 (road vehicles; ASIL) · DO-178C (airborne; DAL) ·
PCI DSS v4.0 (card data stored, processed or transmitted; with a hosted payment page say "SAQ A
scope") · GDPR (people in the EU/EEA) · KVKK 6698 (people in Türkiye) · WCAG 2.2 AA (public-facing
UI; mandatory for the public sector and under the European Accessibility Act, EN 301 549) ·
EU AI Act (AI systems; record the risk class). Anything else the project points to (HIPAA,
SOC 2, EN 50128, ISO 13485…) gets the same rigour.

## Document structure

```markdown
# Standards

> Sources: .cosmo/intent.md, .cosmo/requirements.json, docs/architecture.md · Updated: <YYYY-MM-DD>

## Project classification
| Question | Answer | Evidence |

## Standards that apply
| Id | Standard | Why it applies | Project artefacts | Status |

## Tailoring decisions
One bullet per tailored standard: what is kept, what is left out, why.

## Obligations
### STD-1 ISO/IEC/IEEE 29148
- [x] Every functional requirement has acceptance criteria (.cosmo/requirements.json)
- [ ] Requirement → test traceability for the critical requirements

## Gaps
| Id | Standard | Missing | Closed by | Priority |

## Open questions
| # | Question | Assumption |
```

## Rules

- Be honest: never tick without evidence, never claim certification or compliance — the document
  records intent and evidence, not an audit result. Say when legal advice is needed (GDPR roles,
  PCI scope, medical classification).
- Cite edition and, where useful, the clause (ASVS 4.0.3 V2, GDPR Art. 32, WCAG 2.2 1.4.3), and
  use exactly these names in other documents and in `data.standards`.
- `STD-n` and `GAP-n` ids are permanent.
- Do not edit requirements, diagrams or code here; propose changes as gaps.
