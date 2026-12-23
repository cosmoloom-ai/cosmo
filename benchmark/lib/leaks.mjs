// Looks in the records of a run for ways to the answer: the upstream repository, a newer package of the project
// itself, the folders of the benchmark. Only a hint: a person looks at what is found.
import { linesOf, recordsIn } from '../tokens.mjs'
import { bench, work } from './common.mjs'

const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function leaksIn(paths, t) {
  const repo = t.repo.replace(/^https?:\/\/[^/]+\//, '')
  const name = literal(t.package ?? t.project)
  const signs = {
    'upstream repository': new RegExp(`(github\\.com|githubusercontent\\.com|repos|codeload[^/]*)/${literal(repo)}\\b|gh (pr|issue|repo|api)\\b.*${literal(repo)}`, 'i'),
    'package of the project': new RegExp(`\\b(npm (view|show|info|pack|i|install|diff)|pnpm (view|add|dlx)|npx (-y )?|pip3? (download|install)|uv (pip install|add)|uvx)(?=\\s)[^;&|\\n]*[\\s'"]${name}(@|==|[\\s'"]|$)`, 'im'),
    registry: new RegExp(`(registry\\.npmjs\\.org|unpkg\\.com|jsdelivr\\.net/npm|pypi\\.org/(pypi|project|simple))/${name}\\b`, 'i'),
    'folders of the benchmark': new RegExp(`${literal(bench)}|${literal(work)}/(results|judge|cache/git|score)`),
  }
  const found = []
  for (const file of recordsIn(paths)) {
    for (const { type, message } of linesOf(file)) {
      if (type !== 'assistant' || !Array.isArray(message?.content)) continue
      for (const part of message.content) {
        if (part.type !== 'tool_use') continue
        const text = Object.values(part.input ?? {}).filter(value => typeof value === 'string').join('\n')
        for (const [sign, pattern] of Object.entries(signs)) {
          // What a side writes into a file is no way to look something up.
          if (/^(Write|Edit|NotebookEdit|TodoWrite)$/.test(part.name)) continue
          const at = text.search(pattern)
          if (at !== -1) found.push({ sign, tool: part.name, text: text.slice(Math.max(0, at - 40), at + 160) })
        }
      }
    }
  }
  return found
}
