import { gh, mutate, queryPages } from '../gh/run'
import { listAt, numAt, strAt } from '../gh/shape'
import { splitPatch } from '../patch'

export interface PrFile {
  path: string
  additions: number
  deletions: number
  /** `ADDED`, `MODIFIED`, `DELETED`, `RENAMED`… */
  change: string
  viewed: boolean
}

const FILES_QUERY = `query($owner:String!,$name:String!,$number:Int!,$endCursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){
id files(first:100,after:$endCursor){nodes{path additions deletions changeType viewerViewedState} pageInfo{hasNextPage endCursor}}}}}`

/** The pull request's node id and its files with the viewer's Viewed state. */
export const prFiles = async (cwd: string, number: number): Promise<[id: string, files: PrFile[]]> => parsePrFiles(await queryPages(cwd, FILES_QUERY, { number }))

export function parsePrFiles(pages: unknown[]): [id: string, files: PrFile[]] {
  const files = pages.flatMap((page) => listAt(page, 'data.repository.pullRequest.files.nodes'))
  return [
    strAt(pages[0], 'data.repository.pullRequest.id'),
    files.map((file) => ({
      path: strAt(file, 'path'),
      additions: numAt(file, 'additions'),
      deletions: numAt(file, 'deletions'),
      change: strAt(file, 'changeType'),
      viewed: strAt(file, 'viewerViewedState') === 'VIEWED'
    }))
  ]
}

/** Mark a file Viewed (or not) for the signed-in user. */
export async function setViewed(cwd: string, prId: string, path: string, viewed: boolean): Promise<void> {
  const mutation = viewed ? 'markFileAsViewed' : 'unmarkFileAsViewed'
  await mutate(cwd, `mutation($id:ID!,$path:String!){${mutation}(input:{pullRequestId:$id,path:$path}){clientMutationId}}`, { id: prId, path })
}

/** The pull request's whole patch. */
export const prDiff = (cwd: string, number: number): Promise<string> => gh(cwd, ['pr', 'diff', String(number), '--color', 'never'])

let last: { patch: string; files: Map<string, string> } | null = null

/** One file's part of a whole patch (by its new path, or its old one when it was deleted). */
export function filePatch(patch: string, path: string): string {
  // The files of one patch are looked at one after the other.
  if (last?.patch !== patch) last = { patch, files: splitPatch(patch) }
  return last.files.get(path) ?? ''
}
