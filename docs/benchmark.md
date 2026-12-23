# Cosmo against plain Claude Code

The last thing before a release: the same work given to Cosmo and to Claude Code alone. The goal is that Cosmo gives the better result, at a token cost that is worth it. The numbers decide whether that is so; they are reported as they come out.

## Fair by construction

* **The same for both**: model and effort, commit, prompt word for word, permissions, computer, time limit, Claude Code version. No extra hint for either side.
* **Tasks and their hidden tests are fixed before the first run** and are not changed after it. Neither side sees the tests.
* **Two sets**: Cosmo may be improved on the practice set as often as we like. The final set is run once, after the last change to Cosmo.
* **Five runs of each task on each side**, in turns, because one run says little. All runs count, the bad ones too.
* **Nobody helps**: what a side asks is answered with the same prepared text. Each answer is counted.

## Tasks

Six in the final set, in real open-source projects with a licence that allows it, from small to large:

| Size | Kind |
| --- | --- |
| S | fix a bug from its description |
| S | add a small option with its documentation |
| M | a feature through storage, API and interface |
| M | a refactoring in many files without a change in behaviour |
| L | a feature with parts that can be done side by side |
| L | an upgrade that breaks things in several places |

## What is measured

| | How |
| --- | --- |
| Does it work | share of hidden tests that pass; existing tests that broke |
| Is it good | two reviewers who do not know which side made a diff score correctness, completeness, clarity and unneeded change, 1 to 5 |
| Tokens | input, output, cache written and cache read, each apart, from the agents' own records; all agents of a run together, planning, review and failed attempts included |
| Cost | from those four numbers and the list prices of the day |
| Time | from the prompt to the last commit |
| Help needed | questions and permission prompts |

Quality for the money is shown as well: hidden tests passed for each 100,000 tokens.

## When Cosmo is better

Decided beforehand: over the final set Cosmo passes more hidden tests **and** scores higher with the blind reviewers, breaks no more existing tests, and on the small tasks uses at most 10 % more tokens. On large tasks it may use more; how much more is said next to every result.

If it is not better, the report says so and where, that is fixed, and a new final set is made. The old one is practice then.

## Where the advantage should come from

Cosmo runs the same Claude Code, so it can only win by what is around it: checks that are really run, failures sent back with their output, a second pair of eyes, briefs without ballast, fresh context for each step, and a cheaper model for simple steps. Several agents usually need more tokens than one, so small work stays with one agent and pays nothing extra.
