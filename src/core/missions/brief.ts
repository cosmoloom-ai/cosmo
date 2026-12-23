import type { Attempt, Mission, Step } from './mission'
import { before } from './plan'

/** What the agent of `attempt` is told: its own part in full, and of the rest only what it needs to fit in. */
export function brief(mission: Mission, step: Step, attempt: Attempt): string {
  const others = mission.steps.filter((other) => other !== step && !other.dropped)
  const earlier = before(mission.steps, step)
  const done = others.flatMap((other) => (earlier.has(other.id) ? other.attempts.filter((a) => a.phase === 'merged').map((a) => ({ other, report: a.report.trim() })) : []))
  const beside = others.filter((other) => !earlier.has(other.id) && other.owns.length > 0)
  const part = (title: string, lines: string[]): string[] => (lines.length > 0 ? [`## ${title}`, lines.join('\n')] : [])

  return [
    `# ${step.title}`,
    `This is one step of a larger piece of work: ${mission.goal.trim()}`,
    ...part('Your step', [step.brief.trim()]),
    ...part('Your files', step.owns.length > 0 ? [...step.owns.map((path) => `- \`${path}\``), 'Change others only when your step cannot work without it, and say so in your report.'] : []),
    ...part('Other agents are changing', beside.map((other) => `- ${other.owns.map((path) => `\`${path}\``).join(', ')} (${other.title})`)),
    ...part('What you build on', done.map(({ other, report }) => `- ${other.title}: ${report || 'done'}`)),
    ...part('What went wrong before', step.notes.map((note) => `- ${note.trim().replaceAll('\n', '\n  ')}`)),
    ...part('Checks', step.checks.length > 0 ? ['Cosmo runs these in your worktree after your report. Run them yourself first.', ...step.checks.map((line) => `- \`${line}\``)] : []),
    ...part('When you are done', [
      `Commit your work on \`${attempt.branch ?? 'your branch'}\`, then report with \`cosmo done "what changed, what you checked, what is open"\`.`,
      'If you cannot do it, report that with `cosmo done --failed "why"`: a clear no is better than half a result.'
    ])
  ].join('\n\n')
}

/** What the reviewer of a step is told. It reads and runs, and changes nothing. */
export function reviewBrief(mission: Mission, step: Step, attempt: Attempt): string {
  return [
    `# Review: ${step.title}`,
    `Another agent did one step of a larger piece of work: ${mission.goal.trim()}`,
    `## What it had to do\n\n${step.brief.trim()}`,
    `## What it says it did\n\n${attempt.report.trim() || '(nothing)'}`,
    `## Your part\n\nYou are in its worktree. See what it changed with \`git diff ${mission.branch}...HEAD\`. ${step.checks.length > 0 ? 'The checks passed already.' : 'No checks were run.'} Look for what checks do not find: does it do all of what was asked, is it right in the cases nobody tested, does it break something else, is it written like the code around it? Do not change any file.`,
    '## Your answer\n\n`cosmo done "why it is good"` when it can be merged. `cosmo done --failed "what to fix, with file and line"` when it cannot: only for what is wrong, not for taste. It changes nothing in the project: run it in plan mode, too.'
  ].join('\n\n')
}

/** What the agent that makes the plan is told. */
export function planBrief(mission: Mission): string {
  return [
    `# Plan: ${mission.title}`,
    `Split this goal into steps for several agents that work side by side. You write the plan, you do not do the work.\n\n## The goal\n\n${mission.goal.trim()}`,
    ...(mission.base ? [`The work starts from the branch \`${mission.base}\`, which need not be the one that is checked out here. Where they differ, read files with \`git show ${mission.base}:<path>\`.`] : []),
    `## How

1. Read what you need of the project: its instructions for agents, the parts the goal touches, how it is tested.
2. Find the seams: a step owns files no other step at the same time needs. What several steps build on (a type, a table, an interface) is a step of its own, first and small.
3. As few steps as possible. One agent does a small goal alone: then the plan is one step. More than eight are seldom right.
4. A step's brief says what to do, what it can rely on from the steps before, and when it is done. Its agent sees nothing else of the plan.
5. Checks are command lines that end with 0 when the step is right, as narrow as they can be and fast. Try each one: it has to run now, also when it fails because the work is not there yet.`,
    `## Hand it in

Write the plan to a file outside the repository and hand it in with \`cosmo mission plan ${mission.id} --file <file>\`. It tells you what is wrong with it, if something is. The file is JSON:

\`\`\`json
{
  "steps": [
    { "id": "codes", "title": "Discount codes", "brief": "…", "owns": ["src/discounts"], "needs": [], "checks": ["npm test -- discounts"] },
    { "id": "checkout", "title": "Codes at checkout", "brief": "…", "owns": ["src/cart.ts", "tests/cart.test.ts"], "needs": ["codes"], "checks": ["npm test -- cart"] }
  ]
}
\`\`\`

Then report with \`cosmo done "how you split it, and what you are not sure of"\`. The user reads the plan and starts it.`
  ].join('\n\n')
}

/** To an agent that was cut off. What it did last may be done, half done or not done: it has to look. */
export const PICKED_UP =
  'Cosmo was closed while you were working. Before you go on, look at what is there: `git status`, `git log`, and whether your last command did what it should. Do nothing twice. Then finish your step and report.'

/** To an agent whose turn is over and who did not report. */
export const reminder = (reviews: boolean): string =>
  reviews
    ? 'Cosmo has no answer from you yet. Can it be merged? `cosmo done "why"`, or `cosmo done --failed "what to fix"`.'
    : 'Cosmo has no report from you yet. When your step is done, commit and run `cosmo done "what changed, what you checked, what is open"`; when you cannot do it, `cosmo done --failed "why"`. Otherwise go on.'
