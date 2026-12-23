import { gh, ghJson, mutate } from '../gh/run'
import { list, num, shape, str } from '../gh/shape'

const step = shape({ name: str, status: str, conclusion: str })
const job = shape({ database_id: num, name: str, status: str, conclusion: str, started_at: str, completed_at: str, steps: list(step) })
const run = shape({
  database_id: num, display_title: str, workflow_name: str, head_branch: str, event: str, status: str, conclusion: str, url: str, created_at: str, jobs: list(job)
})
export type RunDetail = ReturnType<typeof run>

/** A CI run with its jobs and their steps. */
export const runDetail = async (cwd: string, id: number): Promise<RunDetail> =>
  run(await ghJson(cwd, ['run', 'view', String(id), '--json', 'databaseId,displayTitle,workflowName,headBranch,event,status,conclusion,url,createdAt,jobs']))

/** Runs it again: all of it, or only what failed. */
export async function rerun(cwd: string, id: number, failedOnly: boolean): Promise<void> {
  await gh(cwd, ['run', 'rerun', String(id), ...(failedOnly ? ['--failed'] : [])])
}
export async function cancelRun(cwd: string, id: number): Promise<void> {
  await gh(cwd, ['run', 'cancel', String(id)])
}

export type ReviewVerb = 'approve' | 'request-changes' | 'comment'

/** Hands in a review of a pull request. */
export async function submitReview(cwd: string, number: number, verb: ReviewVerb, body: string): Promise<void> {
  await gh(cwd, ['pr', 'review', String(number), `--${verb}`, ...(body.trim() ? ['--body-file', '-'] : [])], { input: body })
}

/** Marks a review thread as resolved, or opens it again. */
export async function resolveThread(cwd: string, thread: string, resolved: boolean): Promise<void> {
  const name = resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
  await mutate(cwd, `mutation($id:ID!){${name}(input:{threadId:$id}){clientMutationId}}`, { id: thread })
}
