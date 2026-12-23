import fs from 'node:fs'
import path from 'node:path'
import { AppConfig } from '../core/config'
import { type Job, firstMessage, requestText, serve } from '../core/oneshot'
import { RunSpec, RunState } from '../core/orchestrator'
import { AgentKind } from '../core/providers'
import { inside, samePath } from '../core/util/paths'
import type { App } from './app'
import { text, why } from './text'

/** An answer this old is written to its end. */
const SETTLED_MS = 800
const LOOK_MS = 400

/**
 * Agents without a headless mode answer Cosmo's own questions (requirements, a diagram, a commit message) in a session the user sees and
 * can answer the prompts of. The question is in a file, the answer comes in another; the session ends with it.
 */
export function serveOneShots(app: App): void {
  serve((job) => {
    try {
      start(app, job)
    } catch (error) {
      job.fail(why(error))
    }
  })
}

function start(app: App, job: Job): void {
  const agent = AgentKind.label(job.kind)
  const open = app.workspaces.all().find(({ root }) => samePath(root, job.cwd) || inside(job.cwd, root))
  if (!open) throw new Error(text('oneshot.no_workspace', { agent }))
  const { ws, root } = open
  const file = (what: string): string => path.join(ws.store.runsDir(), `${job.id}.${what}.md`)
  const [request, answer] = [file('request'), file('answer')]
  fs.writeFileSync(request, requestText(job.prompt, answer))

  const sessions = app.sessions.of(root)
  const settings = AppConfig.provider(app.settings.get(), job.kind)
  const run = sessions.start({
    ...RunSpec.default(), title: text('oneshot.session_title'), prompt: firstMessage(request, answer), placement: 'main', cwd: job.cwd, plain: true,
    seat: { role: 'agent', agent: job.kind, model: job.model || settings.default_model, effort: settings.default_effort, permission: settings.default_permission, instructions: '' }
  })
  app.messages.tell({ title: text('oneshot.started', { agent }), tone: 'info' })

  const timer = setInterval(() => {
    const info = app.sessions.run(root, run)
    const isLive = info !== null && RunState.isLive(info.state)
    const written = fs.statSync(answer, { throwIfNoEntry: false })
    if (job.open()) {
      if (written?.size && (!isLive || Date.now() - written.mtimeMs >= SETTLED_MS)) job.finish(fs.readFileSync(answer, 'utf8'))
      else if (!isLive) job.fail(text('oneshot.ended', { agent }))
      else return
    }
    clearInterval(timer)
    if (isLive) sessions.stop(run)
    for (const used of [request, answer]) fs.rmSync(used, { force: true })
  }, LOOK_MS)
}
