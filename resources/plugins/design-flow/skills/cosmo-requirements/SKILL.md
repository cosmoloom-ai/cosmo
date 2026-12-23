---
name: cosmo-requirements
description: Turn what the user wants into numbered, verifiable requirements (IEEE 29148 style, MoSCoW priorities, acceptance criteria) in .cosmo/requirements.json with stable ids. Use when the user asks for requirements, user stories or acceptance criteria, or the intent exists and requirements do not.
references: workspace
metadata:
  short-description: turn an idea into requirements with acceptance criteria
---

# cosmo-requirements

Turn what the user wants into the requirements every later step (diagrams, contracts, UI, tasks)
builds on. They live in `.cosmo/requirements.json` and the Plan's Requirements column shows and
edits them. The structure follows **ISO/IEC/IEEE 29148**; quality categories follow
**ISO/IEC 25010**. Read `references/workspace.md` once for the file formats.

## Steps

1. Read `.cosmo/intent.md` and `.cosmo/requirements.json`. If requirements exist you are
   **updating**: keep every id and the wording that is still right; refine text in place.
2. Read, when present: `docs/standards.md` (obligations become compliance requirements citing the
   standard and clause), the Manifest (`.cosmo/manifest.md`, for non-functional requirements), and
   any document the user put in `docs/`. A `.docx` without a Markdown twin is input: convert it to
   text (`pandoc -t markdown`, python-docx, or unzip `word/document.xml`) and say which file you read.
3. List what is unclear or contradictory. Business decisions belong to the user: ask the few that
   change the requirements most with `cosmo ask --wait "…"`, one question per call; record the rest
   as open questions in your report with the assumption you made.
4. Write the requirements (format below), then check each against 29148's characteristics:
   necessary, unambiguous, singular, feasible, verifiable, correct; and the set: consistent,
   non-redundant, bounded. Concretely: every functional requirement is testable (an observer could
   say pass/fail) and has acceptance criteria; every non-functional one carries a number (time,
   size, percentage) or a named standard clause; no two say the same thing.
5. Report with `cosmo done`: how many requirements, the open questions, and what would help next
   (diagrams, contracts or tasks).

## Format

```json
[{ "id": "R-007", "kind": "non_functional", "priority": "should",
   "text": "The system shall show the order list within 1 s for 10 000 orders on a mid-range laptop.",
   "acceptance": "Measured with the seeded data set: p95 under 1 s\nNo request blocks the UI thread" }]
```

- `text` starts with "The system shall …" (in the workspace language's equivalent).
- `acceptance`: one checkable criterion per line; Given/When/Then is welcome for behaviour.
- `kind`: `functional` or `non_functional`; compliance requirements are non-functional and name
  the standard and clause ("GDPR Art. 17").
- `priority`: MoSCoW `must`, `should`, `could`, `wont`. Be honest: at most about half are Must.
  `wont` records what is explicitly out of scope for now.

## Rules

- Ids are permanent: never renumber, never reuse an id for different text. A new requirement gets
  the next free number. A requirement that no longer applies is removed from the list; mention it
  in your report so tasks that cite it can be updated.
- One behaviour per requirement: split "and" requirements.
- Keep the domain language: the terms here become the names in diagrams and code.
- A full SRS document (`docs/requirements.md`, 29148 structure: introduction, overall description,
  functional, interface, quality and compliance requirements, traceability, open questions) only
  when the user asks for one; the JSON stays the source of truth.
- Do not write code, diagrams or tasks in this skill.
