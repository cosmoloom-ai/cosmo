import path from 'node:path'
import * as bus from '../core/bus'
import { newId } from '../core/model'
import * as claude from '../core/session/claude'
import { appendLine } from '../core/store'
import { secondsFrom, type Context, type Words } from './context'
import { waitFor } from './wait'

/**
 * Claude Code runs this for every hook event. The event is kept for the app; a permission request also waits for Allow or
 * Deny in Cosmo. It must never fail the agent: with any problem the answer is `{}`, "go on as usual".
 */
export async function hook(c: Context, { words: [agent = 'claude'] }: Words): Promise<void> {
  let reply = '{}'
  try {
    const event: unknown = JSON.parse(await c.io.stdin())
    if (agent === 'claude' && c.run !== null) reply = await claudeHook(c, c.run, event as Record<string, unknown>)
  } catch {
    // Not an event, or it could not be kept.
  }
  c.say(reply)
}

async function claudeHook(c: Context, run: string, raw: Record<string, unknown>): Promise<string> {
  const log = path.join(c.store.runsDir(), `${run}.hooks.jsonl`)
  const record = (event: object): void => appendLine(log, JSON.stringify(event))
  const event = claude.trimPayload(raw) as Record<string, unknown>
  if (event.hook_event_name !== 'PermissionRequest') {
    record(event)
    return '{}'
  }
  const hold = secondsFrom('COSMO_PERMISSION_HOLD', 90)
  const request = newId('perm')
  record({ ...event, cosmo_request: request, cosmo_held: hold > 0 })
  if (hold === 0) return '{}'
  const allowed = await waitFor(bus.decisionsDir(c.store, run), hold * 1000, () => bus.takeDecision(c.store, run, request))
  // The app shows an answer as done only once it was taken: this hook may have given up just before it came.
  record({ hook_event_name: allowed === null ? 'CosmoPermissionReleased' : 'CosmoPermissionTaken', cosmo_request: request })
  return claude.permissionReply(allowed)
}
