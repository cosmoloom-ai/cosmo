import type { Attempt, Mission, Step } from './mission'
import { before } from './plan'

const part = (title: string, lines: string[]): string[] => (lines.length > 0 ? [`## ${title}`, lines.join('\n')] : [])
/** One agent does all of it: then the goal, as the user wrote it, is all there is to say. */
const isAlone = ({ steps }: Mission): boolean => steps.filter((step) => !step.dropped).length === 1

/** What the agent of `attempt` is told: its own part in full, and of the rest only what it needs to fit in. */
export function brief(mission: Mission, step: Step, attempt: Attempt): string {
  const goal = mission.goal.trim()
  return [
    `# ${step.title}`,
    ...(isAlone(mission) ? [goal] : [`This is one step of a larger piece of work: ${goal}`]),
    ...part('Your step', step.brief.trim() ? [step.brief.trim()] : []),
    ...around(mission, step, attempt)
  ].join('\n\n')
}

/** To the session that wrote the plan, when the user said yes: it does a step itself, and has the goal and the project before it. */
export function goOn(mission: Mission, step: Step, attempt: Attempt): string {
  const own = step.brief.trim()
  return [
    isAlone(mission)
      ? 'The user said yes to your plan. Now do all that the goal asks for yourself, here in your worktree. The words of the goal count, not those of your plan.'
      : `The user said yes to your plan. You do the step \`${step.id}\` (${step.title}) yourself, here in your worktree. Other agents do the rest.`,
    ...part('Your step', own ? [own] : []),
    ...around(mission, step, attempt)
  ].join('\n\n')
}

/** Whose files are whose, what is there already, and how the step ends. */
function around(mission: Mission, step: Step, attempt: Attempt): string[] {
  const others = mission.steps.filter((other) => other !== step && !other.dropped)
  const earlier = before(mission.steps, step)
  const done = others.flatMap((other) => (earlier.has(other.id) ? other.attempts.filter((a) => a.phase === 'merged').map((a) => ({ other, report: a.report.trim() })) : []))
  const beside = others.filter((other) => !earlier.has(other.id) && other.owns.length > 0)
  return [
    ...part('Your files', step.owns.length > 0 ? [...step.owns.map((path) => `- \`${path}\``), 'Change others only when your step cannot work without it, and say so in your report.'] : []),
    ...part('Other agents are changing', beside.map((other) => `- ${other.owns.map((path) => `\`${path}\``).join(', ')} (${other.title})`)),
    ...part('What you build on', done.map(({ other, report }) => `- ${other.title}: ${report || 'done'}`)),
    ...part('What went wrong before', step.notes.map((note) => `- ${note.trim().replaceAll('\n', '\n  ')}`)),
    ...part('Checks', step.checks.length > 0 ? ['Cosmo runs these in your worktree after your report. Run them yourself first.', ...step.checks.map((line) => `- \`${line}\``)] : []),
    ...part('When you are done', [
      `Commit your work on \`${attempt.branch ?? 'your branch'}\`, then report with \`cosmo done "what changed, what you checked, what is open"\`.`,
      'If you cannot do it, report that with `cosmo done --failed "why"`: a clear no is better than half a result.'
    ])
  ]
}

/** What the reviewer of a step is told. It reads and runs, and changes nothing. `guide`: how the user has reviews done, when there is such a skill. */
export function reviewBrief(mission: Mission, step: Step, attempt: Attempt, guide: string | null = null): string {
  const goal = mission.goal.trim()
  return [
    `# Review: ${step.title}`,
    isAlone(mission) ? `Another agent worked on this:\n\n${goal}` : `Another agent did one step of a larger piece of work: ${goal}`,
    ...part('What it had to do', step.brief.trim() ? [step.brief.trim()] : []),
    ...part('What it says it did', [attempt.report.trim() || '(nothing)']),
    ...part('Your part', [
      `You are in its worktree. See what it changed with \`git diff ${mission.branch}...HEAD\`. ${step.checks.length > 0 ? 'The checks passed already.' : 'No checks were run.'} Do not change any file.`,
      '',
      '1. Take the request apart: every sentence that asks for something is a point, also those that only say what has to work together with it, or what must not change.',
      '2. Try each point yourself, with an input its author will not have thought of. To read that it is there is not enough.',
      '3. See what else it could break, and whether it is written like the code around it, without more than was asked for.'
    ]),
    ...part('How to review', guide ? [guide.trim()] : []),
    ...part('Your answer', [
      'One line for each point: what you tried, and what came of it. Name the points you did not try.',
      '`cosmo done "…"` when it can be merged. `cosmo done --failed "…"` when it cannot, with file and line of what to fix: only for what is wrong, not for taste. It changes nothing in the project: run it in plan mode, too.'
    ])
  ].join('\n\n')
}

/** What the agent that makes the plan is told. It goes on with the first step itself, so nothing it reads is read twice. */
export function planBrief(mission: Mission): string {
  return [
    `# Plan: ${mission.title}`,
    'Decide who works on this goal, and hand in the plan. Change nothing yet: the user reads the plan first. After that **you do the first step yourself**, in this same worktree.',
    `## The goal\n\n${mission.goal.trim()}`,
    `## One agent, or several?

Look at the project only as far as you need for this answer. You read the rest when you work.

**One agent** is right when one can do it in one sitting, when the parts change the same files, or when each part waits for the one before. Most goals are like that. Every further agent reads the project again, which costs time and tokens. Then this is the whole plan, and the goal goes along as the user wrote it:

\`\`\`
cosmo mission plan ${mission.id} --alone --check "<command>"
\`\`\`

**Several agents** are right when there are two or more large parts in different files, each worth an agent's while, that can be done at the same time. What they build on (a type, a table, an interface) is a step of its own, first and small; you do that one.

A check is a command line that ends with 0 when the work is right, as narrow as it can be and fast; \`--check\` can stand there more than once. Try each one: it has to run now, also when it fails because the work is not there yet.`,
    `## The plan for several agents

Write it to a file outside the repository and hand it in with \`cosmo mission plan ${mission.id} --file <file>\`. It says what is wrong with it, if something is.

\`\`\`json
{
  "steps": [
    { "id": "codes", "title": "Discount codes", "brief": "…", "owns": ["src/discounts"], "needs": [], "checks": ["npm test -- discounts"] },
    { "id": "checkout", "title": "Codes at checkout", "brief": "…", "owns": ["src/cart.ts", "tests/cart.test.ts"], "needs": ["codes"], "checks": ["npm test -- cart"] }
  ]
}
\`\`\`

- Each agent gets the goal word for word, its own brief, and whose files to leave alone. So a brief does not repeat the goal: it says which part of it is this step's, and what has to fit together with the others (names, types, formats). A few sentences.
- \`owns\`: the files a step changes. No other step at the same time needs them.
- As few steps as possible. More than five are seldom right.`,
    'Then end your turn, with one sentence on how you split it or why not. Cosmo tells you when to go on.'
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
