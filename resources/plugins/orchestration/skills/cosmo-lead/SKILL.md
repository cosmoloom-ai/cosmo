---
name: cosmo-lead
description: "Lead other coding agents from a Cosmo session: decide whether to split, start helpers, give each its own worktree, watch and steer them, hold work at a decision gate, answer their permission prompts, compare two attempts and bring the results together. Use when a task is big enough for several agents, when the user asks for agents side by side, or when you coordinate running agents."
metadata:
  short-description: "lead several agents: split, delegate, watch, bring together"
---

# cosmo-lead

How to run other agents well. The messages themselves (`ask`, `send`, `spawn`, `wait`, `done`) are in
the `cosmo-protocol` skill.

## Split only when it pays

Every helper starts without what you know and costs the user its own tokens. Start one when a part can
be described completely in a few sentences, does not touch files another part touches, and takes longer
than explaining it. Two or three agents with clear borders finish sooner than six that overlap. When the
parts share a contract (an API, a type, a schema), write that contract yourself first, commit it, and
only then split.

When the whole goal can be planned before anyone starts, hand the leading to Cosmo: a mission starts,
checks, reviews and merges by itself. See `cosmo-mission`.

## Start helpers

```
cosmo agent installed                       # the agents this computer has
cosmo spawn codex "Write the migration for …"
cosmo wait --timeout 600                    # reports and replies come here
```

A helper from `cosmo spawn` works in your folder, never has more permission than you, and its report comes
to you by itself. Two agents that change code at the same time need a worktree each:

```
cosmo worktree create cosmo/cart-api --base main        # prints the new folder
cosmo agent start cart-api --kind codex --cwd <folder> --prompt "<the brief>"
```

An agent from `cosmo agent start` is a session of its own, not your helper: nothing tells it about you.
End its brief with `cosmo send <your COSMO_RUN_ID> "<summary>"` as the way to report, or wait for it and
read what it wrote.

A brief has: the goal in one sentence, the files it owns, the files it must not touch, the contract it
builds against, "done when" as checks it can run, and how to report.

## Watch and steer

```
cosmo agent list                            # id, state and title of each session
cosmo agent wait <id> --for idle            # also returns when it asks, failed or was stopped
cosmo agent show <id>                       # so look at the state before you go on
cosmo agent read <id> --limit 60
cosmo agent send <id> "Keep the old endpoint; the mobile app still calls it."
```

- Wait instead of asking again and again. If there is nothing else to do, end your turn: Cosmo brings
  reports to you as a new message.
- Correct early and in one message. An agent that went the wrong way twice needs a better brief, not a
  third hint: stop it and write the brief again.
- When the user lets coordinators answer, a helper's permission prompt reaches you with its id:
  `cosmo approve <prompt-id>` or `cosmo deny <prompt-id> --reason "…"`. Approve only what its brief
  needs. Anything that deletes, publishes, pays or leaves this computer goes to the user:
  `cosmo ask --approval --wait "…"`.

## Hold work at a decision

When a decision blocks a task and nobody can guess it, make a gate. It is shown to the user, and others
can wait for it too:

```
cosmo gate create --question "Which refund states are final?" --options "succeeded,succeeded and canceled" --task <task-id>
cosmo gate wait <gate-id> --timeout 600     # prints the answer
cosmo gate list --open
```

Resolve a gate yourself (`cosmo gate resolve <gate-id> "<answer>"`) only when the user told you the answer.

## Two attempts, one result

When the user wants agents side by side on the same task, give both the same brief and the same base
commit, each in its own worktree, and do not show one the other's work. Then compare on evidence:

1. Run the same checks in both worktrees: build, tests, the "done when" list.
2. Read both diffs against the base (`git -C <folder> diff <base>...HEAD`).
3. Compare in this order: does it do what was asked, what does it break, how much will it cost to live
   with, how much changed. Name the winner and the reason; name what is worth taking from the other.
4. The user decides. Do not merge or delete either worktree before that.

## Bring it together

- Merge one branch at a time, run the checks after each, and fix a conflict by keeping both intentions.
- Read every diff yourself. A report says what an agent meant to do; the diff says what it did.
- When the result is in, remove what you made: `cosmo worktree rm <branch>`. It refuses while there is
  uncommitted work; look at that work before you even think of `--force`.
- Report with `cosmo done`: what each part delivered, what you checked yourself, what is open.
