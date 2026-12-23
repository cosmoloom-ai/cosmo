---
name: cosmo-mission
description: "Plan a mission: split one goal into steps that several coding agents do side by side, each in its own worktree with files of its own and checks that prove it works, which Cosmo then runs, checks, reviews and merges. Use when Cosmo asks you for the plan of a mission, or when the user wants a large goal done by several agents from start to end without leading them by hand."
metadata:
  short-description: plan or run a mission of several steps
---

# cosmo-mission

A mission is a goal, a plan and one branch. You make the plan. Cosmo does the rest: it starts an agent
for each step in a worktree of its own, runs the step's checks, has the work reviewed when the user wants
that, merges it into the mission's branch, runs the checks again on the result, and sends work back to
its agent when something does not hold. The user reads the plan first and starts it. You cannot.

To lead helpers yourself while they work, use `cosmo-lead` instead.

## Is it worth a mission?

Every agent starts from nothing and reads the project again: that costs time and tokens. Say so, and
plan a single step, when one agent would finish the goal in one sitting, or when every part changes the
same few files. A plan with one step is a good plan for a small goal: it is still checked and reviewed.

## Make the plan

1. **Read first.** The project's instructions for agents, the code the goal touches, how it is built and
   tested. A plan made from file names is a guess.
2. **Find what others build on.** A type, a schema, an interface that two steps need is a step of its
   own: first, small, and exact. Everything after it `needs` it.
3. **Give every step its files.** Two steps that can run at the same time never `own` the same path.
   When they would, let one need the other, or cut somewhere else.
4. **Write the brief for someone who knows nothing.** What to do, what is there already to build on, what
   to leave alone, and what is true when it is done. Its agent sees the goal, its own brief, whose files
   to leave alone and the reports of the steps before it, and nothing else of the plan.
5. **Give it a check that can fail.** A command that ends with 0 only when the step is right: the narrow
   test, the type check, the build. Prefer one that takes seconds. Run it now and see that it starts:
   it may fail because the work is not there yet, not because the command is wrong. A check that passes
   before the work is done proves nothing, unless it guards what must not break.
6. **Keep it small.** Two to five steps are usual. More than eight is a sign that this is two missions.

## Hand it in

```
cosmo mission show <id>                     # the goal in the user's words
cosmo mission plan <id> --file plan.json    # says what is wrong; hand it in again until nothing blocks
```

```json
{
  "steps": [
    {
      "id": "codes",
      "title": "Discount codes",
      "brief": "Add `DiscountCode` (code, percent, expires_at) in `src/discounts/` with a lookup that ignores case. Expired codes are not found. Follow `src/coupons/` for style.",
      "owns": ["src/discounts"],
      "needs": [],
      "checks": ["npm test -- discounts", "npx tsc --noEmit"]
    },
    {
      "id": "checkout",
      "title": "Codes at checkout",
      "brief": "The cart takes one code and shows what it saves. Use `findCode` from `src/discounts`. A wrong code shows `cart.code_unknown` and changes nothing.",
      "owns": ["src/cart", "tests/cart.test.ts"],
      "needs": ["codes"],
      "checks": ["npm test -- cart"]
    }
  ]
}
```

- Keep `plan.json` out of the repository, or give the plan on standard input with `--file -`.
- `"agents": ["claude", "codex"]` on a step has both do it, and the user picks the better one. That costs
  twice; use it for the one step where the approach is open, or when the user asks.
- With Cosmo's MCP server, `mission_show` and `mission_plan` do the same.

When it is in, tell the user in a few sentences how you split it, what you are not sure of, and what they
have to decide. If the goal leaves out something that changes the plan, ask before you plan:
`cosmo ask --wait "…"`.

## When you are the agent of a step

Your brief says it. Stay in your files. Commit. Run the checks yourself before you report with
`cosmo done "what changed, what you checked, what is open"`: the agents after you read that report, so
name what they can build on. When it cannot be done as written, `cosmo done --failed "why"` early is worth
more than a workaround nobody asked for.
