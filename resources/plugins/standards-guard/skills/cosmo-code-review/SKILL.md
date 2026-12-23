---
name: cosmo-code-review
description: "Review a change before it is committed or merged: another agent's worktree, a branch, a pull request or the uncommitted work. Finds bugs that matter, proves each one, and gives a clear verdict. Use when the user or a leader asks to review a diff, a branch, a PR or what an agent did. For a review of the design against principles use cosmo-design-review."
metadata:
  short-description: review a change
---

# cosmo-code-review

A review answers one question: can this go in? Change nothing while you review, unless you were asked to
fix what you find.

## 1. Know what was asked

Read the task (`cosmo task list`), the requirements it names, the issue or the pull request's text, and
the Manifest's Required rules (`.cosmo/manifest.md`) when there is one. Without knowing what was wanted
you can only judge style.

## 2. See the whole change

```
git status --short
git diff <base>...HEAD          # the branch
git diff HEAD                   # what is not committed yet
```

New files that git does not track are part of the change. Read the files around the diff, not only the
changed lines: callers of a changed function, the other places that write the same data, the tests.

## 3. Look for what hurts

In this order:

1. **It does not do what was asked**, or does something nobody asked for.
2. **It breaks what worked**: changed defaults, renamed fields, callers that were not updated, stored data
   an older version wrote.
3. **It fails in cases nobody tried**: empty, very large, twice at the same time, in the middle of an
   error, without network, another language or time zone.
4. **It loses or leaks something**: data overwritten without a way back, secrets in logs, input that
   reaches a shell, a query or a path, a check only the interface makes.
5. **Its tests prove nothing**: they repeat the code, never fail, or were changed to pass.

Style, names and taste come last, and only when they will mislead the next reader.

## 4. Prove it

For each suspicion find the line and the input that makes it go wrong, and run it when you can. What you
cannot prove but still believe is reported as a question, not as a finding. Run the build and the tests
yourself: "tests pass" in a report is a claim.

## 5. Say it

- **Verdict** first: *ready*, *ready after the fixes below*, or *not ready*, with one sentence why.
- **Findings**, worst first, each with `path/to/file.ts:42`, what goes wrong with which input, and the
  smallest fix.
- **Checked**: what you ran and its result, and what you did not look at.

No praise, no summary of the diff, no list of small remarks to look thorough. No findings is a good
result: say so, and say what you checked.

Send the author's agent its findings with `cosmo send <run-id> "…"`, or report to whoever asked with
`cosmo done "…"`. Findings that will not be fixed now become tasks: `cosmo task add "…" --detail "…"`.
