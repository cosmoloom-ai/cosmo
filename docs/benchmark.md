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
| Tokens | input, output, cache written and cache read, each apart, from the agents' own records; all agents of a run together, failed attempts included |
| Cost | from those four numbers and the list prices of the day |
| Time | from the prompt to the last commit |
| Help needed | questions and permission prompts |

Quality for the money is shown as well: hidden tests passed for each 100,000 tokens.

## When Cosmo is better

Decided beforehand: over the final set Cosmo passes more hidden tests **and** scores higher with the blind reviewers, breaks no more existing tests, and on the small tasks uses at most 10 % more tokens. On large tasks it may use more; how much more is said next to every result.

If it is not better, the report says so and where, that is fixed, and a new final set is made. The old one is practice then.

## Where the advantage should come from

Cosmo runs the same Claude Code, so it can only win by what is around it: parts of large work done side by side, by the agent and the model that suit each, in contexts that hold only their part; answers that come back in one message; and nothing sent along that the work does not need. Several agents usually need more tokens than one, so small work stays with one agent and pays nothing extra.

## Measured on 2026-12-24

Four of the practice tasks, Claude Opus 5.6 at high effort, the same Claude Code for all. Next to plain Claude Code ran two other desktop apps that work with the same agents. The numbers are means; the percentages say how much more than Cosmo the others took.

| Task | Rounds | Cosmo | Claude Code | First app | Second app |
| --- | --- | --- | --- | --- | --- |
| S, one agent | 6, 5, 5, 3 | $0.56, 90 s | +14 %, +9 % | +36 %, +17 % | +11 %, +19 % |
| M, one agent | 4, 4, 4, 3 | $1.33, 175 s | +11 %, +6 % | +10 %, +2 % | +4 %, same |
| L, one agent | 2, 4, 4, 2 | $2.78, 534 s | +4 %, +5 % | +13 %, +21 % | +6 %, +2 % |
| L in six parts, one agent | 1, 3, 3, 1 | $4.10, 1,032 s | +7 %, +10 % | +18 %, +22 % | +6 %, +23 % |
| The same, divided | 2, 2, 2, 2 | $6.32, 456 s | +28 %, +51 % | +52 %, +148 % | +35 %, +161 % |

All passed every hidden test, but for one that the first app missed in both rounds of the divided work. No side broke an existing test.

* **With one agent the difference is small**, about what one round differs from the next. That is as it should be: Cosmo runs the same agent and must not add to it.
* **Divided, Cosmo is ahead**: the agent that divides the work does a part itself, so five agents do what the others need six for, and with a third fewer answers.
* **Dividing costs more than one agent**, here 54 % for less than half the time. That is why one agent is the default.
* **It is no final set.** Cosmo was corrected on these tasks, there were few rounds, and nobody scored how the code reads.

## The browser tool, measured on 2026-12-25

One task, Claude Opus 5.6 at high effort: sign in to a running web application, fill in three forms, then look at a picture of six pages, each in a wide window and at the size of a phone, and write down what is wrong. Two rounds each, Cosmo before and after the work on the tool (P16, P17 and P18 in `lessons.md`), its window behind another one that fills the screen, as when the user does something else meanwhile.

| | Before | After |
| --- | --- | --- |
| Time | 941 s, 877 s | 146 s, 102 s |
| Cost | $1.73, $1.90 | $1.22, $0.88 |
| Tokens | 2.6 M, 3.3 M | 1.1 M, 0.6 M |
| Answers of the model | 36, 46 | 19, 10 |
| Pictures that never came | 26, 23 | none |

* The four reports name largely the same faults. Most have a small one or two that the others lack, those from before the work, too: the check did not get worse, and it is not shown that it got better.
* Each picture that never came was waited for for 20 seconds, and the agent tried again. The tokens are saved by `steps` (about eight in a call) and by pictures that come with the answer.
* The first round of "after" still had a fault that swallowed presses; the second is without it.
* This is the hard case. With Cosmo's window in front its pages were drawn before, too; how much is gained there was not measured with an agent.
