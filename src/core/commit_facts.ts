import { readBounded } from './git'

/** Answers kept at most; the oldest go first. */
const KEPT = 2000
const facts = new Map<string, Promise<string>>()

/** What git says about commits named by their hashes: it never changes, so each question is asked once. */
export function commitFact(dir: string, ...args: string[]): Promise<string> {
  const key = args.join('\0')
  const known = facts.get(key)
  if (known) return known
  if (facts.size >= KEPT) facts.delete(facts.keys().next().value!)
  const answer = readBounded(dir, args)
  facts.set(key, answer)
  answer.catch(() => facts.delete(key))
  return answer
}

/** Commits only `head` has, and only `base` has. */
export async function distance(dir: string, base: string, head: string): Promise<{ ahead: number; behind: number }> {
  if (base === head) return { ahead: 0, behind: 0 }
  const [behind = 0, ahead = 0] = (await commitFact(dir, 'rev-list', '--left-right', '--count', `${base}...${head}`)).trim().split('\t').map(Number)
  return { ahead, behind }
}
