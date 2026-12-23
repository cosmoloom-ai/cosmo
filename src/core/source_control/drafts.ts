import { checkoutState, currentBranch, isCosmoState, readBounded, readFile, userAsked } from '../git'
import { inIndex } from '../git_ops'
import { fields as fieldsOf, optStr } from '../util/fields'
import { reason } from '../util/paths'
import { normalizeBaseRef } from './state'

/** How many characters of diff a prompt carries. */
const DIFF_BUDGET = 200_000
/** How many new files it shows. */
const NEW_FILES = 40

// ---- fitting a diff into a prompt ----

/** The start of `text`, `max` long at most, never half a character. */
const start = (text: string, max: number): string => text.slice(0, /[\uD800-\uDBFF]/.test(text[max - 1] ?? '') ? max - 1 : max)

function capped(text: string, max: number): string {
  if (text.length <= max) return text
  const kept = start(text, max)
  return `${kept}\n\n[${text.length - kept.length} more characters not shown]`
}

/** One file's diff in `room`, cut at the end of a line where possible, with a note of what is missing. */
function cutSection(section: string, room: number): string {
  if (section.length <= room) return section
  const note = (missing: number): string => `\n...(diff truncated, ${missing} characters omitted)\n`
  const longest = note(section.length)
  if (longest.length >= room) return start(longest, room)
  const kept = start(section, room - longest.length)
  const lineEnd = kept.lastIndexOf('\n')
  const lines = lineEnd > kept.length / 2 ? kept.slice(0, lineEnd) : kept
  return lines + note(section.length - lines.length)
}

/** Fit a diff into `budget`. Its files share the room evenly, and what a small one leaves goes to the larger, so none is pushed out. */
export function truncateDiff(diff: string, budget: number): string {
  if (diff.length <= budget) return diff
  const sections = diff.split(/(?<=\n)(?=diff --git )/)
  // The smallest first: each takes an equal part of what is left, or less.
  const bySize = sections.map((_, i) => i).sort((a, b) => sections[a]!.length - sections[b]!.length)
  let left = budget
  bySize.forEach((section, i) => {
    sections[section] = cutSection(sections[section]!, Math.floor(left / (bySize.length - i)))
    left -= sections[section]!.length
  })
  return sections.join('')
}

// ---- commit messages ----

const NOT_COSMO = ['--', '.', ':(exclude).cosmo']

/** What git says, or nothing: a draft is made from what can be read. */
const read = (cwd: string, args: string[]): Promise<string> => readBounded(cwd, args).catch(() => '')

/** The prompt for a commit message: what is staged, or, with nothing staged, every change, as Commit then stages them all. */
export const commitMessagePrompt = (cwd: string): Promise<string> =>
  userAsked(async () => {
    const { branch, changes } = await checkoutState(cwd)
    const mine = changes.filter((c) => !isCosmoState(c.path))
    const staged = mine.some(inIndex)
    const out = await read(cwd, ['diff', staged ? '--cached' : 'HEAD', '--patch-with-stat', ...NOT_COSMO])
    const patchAt = /^diff --git /m.exec(out)?.index ?? out.length
    const [files, patch] = [out.slice(0, patchAt).trimEnd(), out.slice(patchAt)]
    const added = staged ? [] : mine.filter((c) => c.code === '??').map((c) => c.path)
    if (!added.length) return commitPrompt(branch, files, patch)
    const shown = await Promise.all(added.slice(0, NEW_FILES).map((file) => asNewFile(cwd, file)))
    return commitPrompt(branch, `${files}\nNew files:\n${added.join('\n')}`, patch + shown.join(''))
  })

/** An untracked file as a diff that adds it; empty for one that is no text. */
async function asNewFile(cwd: string, file: string): Promise<string> {
  const text = await readFile(cwd, file).catch(() => null)
  if (text === null) return ''
  const lines = text.replace(/\n$/, '').split(/\r?\n/)
  return `\ndiff --git a/${file} b/${file}\nnew file\n--- /dev/null\n+++ b/${file}\n${lines.map((line) => `+${line}\n`).join('')}`
}

const commitPrompt = (branch: string | null, files: string, patch: string): string => `\
Write the git commit message for the changes below.
Answer with the message only: no introduction, no quotes, no code fences.

Guidelines:
- Subject line in the imperative, at most 72 characters, without a final period.
- If more needs saying, add a blank line and a short body on why the change was made.
- Describe the main change a user or developer would notice.
- Base it only on these changes.
- Add no trailers such as Co-authored-by.

Branch: ${branch ?? '(detached)'}

Files:
${capped(files, 6000)}

Diff:
\`\`\`diff
${patch.trim() ? truncateDiff(patch, DIFF_BUDGET) : '(no diff available: judge the change from the file list)'}
\`\`\``

/** The commit message in an agent's answer: no fences or quotes around it, no period after the subject. */
export function cleanCommitMessage(raw: string): string {
  let text = raw.trim()
  if (text.startsWith('```')) text = text.split('\n').slice(1).filter((line) => !line.trimStart().startsWith('```')).join('\n').trim()
  text = text.replace(/^"([^]*)"$/, '$1')
  const [first = '', ...rest] = text.split('\n')
  const subject = first.trim().replace(/\.+$/, '').trimEnd() || 'Update project files'
  const body = rest.join('\n').trim()
  return body ? `${subject}\n\n${body}` : subject
}

// ---- pull requests ----

/** The fields of a pull request an agent drafts. */
export interface PrFields {
  base: string
  title: string
  body: string
  draft: boolean
}

/** The prompt for them, from the branch's commits and its diff against `base`. */
export const prFieldsPrompt = (cwd: string, base: string, current: PrFields): Promise<string> =>
  userAsked(async () => {
    const [branch, commits, files, patch] = await Promise.all([
      currentBranch(cwd),
      read(cwd, ['log', '--format=%h %s', '--end-of-options', `${base}..HEAD`]),
      read(cwd, ['diff', '--stat', '--end-of-options', `${base}...HEAD`]),
      read(cwd, ['diff', '--end-of-options', `${base}...HEAD`])
    ])
    return `\
Draft the pull request for the branch below.
Answer with one compact JSON object and nothing else, shaped like:
{"base":"branch-name","title":"short title","body":"markdown description","draft":false}

Guidelines:
- The commits and the diff are the facts; do not add anything they do not show.
- Keep the current base unless the diff plainly belongs on another branch.
- Title: short and specific, no final period.
- Body: open with \`## Problem\` and \`## Solution\` in plain words, details after.
- The current description may follow a template: keep all its headings, sections and checklists, merge Problem and Solution into equivalent \
sections instead of repeating them, and mark unknown items TODO or leave them unchecked.
- No issue is linked; do not make one up.
- Mention testing only if the changes show it.
- draft is true only for work that is clearly unfinished or not safe to review yet.
- No other keys (labels, reviewers), no prose, no code fences.

Head branch: ${branch && branch !== 'HEAD' ? branch : '(detached)'}
Current base: ${normalizeBaseRef(base)}
Current title: ${current.title || '(empty)'}
Current description: ${current.body || '(empty)'}
Current draft: ${current.draft}
Linked issue: (none)

Commits:
${capped(commits.trim() || '(none)', 8000)}

Changed files:
${capped(files.trim() || '(none)', 8000)}

Diff:
\`\`\`diff
${truncateDiff(patch, DIFF_BUDGET)}
\`\`\`

Reminder: reply with the JSON object only (base, title, body, draft).`
  })

/** The fields in the agent's answer (from the first `{` to the last `}`); one it left out keeps `fallback`'s value. */
export function parsePrFields(raw: string, fallback: PrFields): PrFields {
  const answer = answered(raw)
  const title = optStr(answer.title)?.trim().replace(/\.+$/, '') || fallback.title.trim()
  return {
    base: optStr(answer.base)?.trim() || fallback.base,
    title: title || 'Update project files',
    body: optStr(answer.body)?.trimEnd() ?? fallback.body,
    draft: typeof answer.draft === 'boolean' ? answer.draft : fallback.draft
  }
}

function answered(raw: string): Record<string, unknown> {
  const [from, to] = [raw.indexOf('{'), raw.lastIndexOf('}')]
  try {
    return fieldsOf(JSON.parse(from >= 0 && to > from ? raw.slice(from, to + 1) : raw))
  } catch (e) {
    throw new Error(`the agent's answer is not JSON: ${reason(e)}`, { cause: e })
  }
}
