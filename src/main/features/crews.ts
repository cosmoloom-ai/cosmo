import { AppConfig } from '../../core/config'
import * as crews from '../../core/crew'
import { Crew, type Seat } from '../../core/crew'
import { detect } from '../../core/providers'
import { effortsOf, effortThatFits } from '../../shared/agents'
import type { CrewTemplate } from '../../shared/crews'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text } from '../text'

/** The crews of a workspace. */
export const crewsFeature = (app: App) => {
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  /** A seat of a template as it can be here: an agent that is not on this computer gives it to the default one, and the effort is one its CLI lists. */
  const here = (seat: Seat): Seat => {
    const settings = app.settings.get()
    const found = detect.installed(seat.agent) ? seat : { ...seat, agent: AppConfig.defaultSeat(settings, seat.role).agent, model: 'default' }
    const agent = app.agents.list().agents.find(({ id }) => id === found.agent)!
    // Not asked yet: a session finds the effort that fits when it starts.
    return agent.models.length === 0 ? found : { ...found, effort: effortThatFits(effortsOf(agent, found.model), found.effort) }
  }
  const save = (root: string, crew: Crew): void => {
    crews.upsert(storeOf(root), crew)
    app.workspaces.get(root).ws.events.bump('crews')
  }
  return {
    call: {
      templates: (): CrewTemplate[] => crews.templates().map(({ id, crew: { leader, members } }) => ({ id, agents: [leader, ...members].map((seat) => here(seat).agent) })),
      /** Adds a crew from a template, or a leader alone, and returns its id. */
      create(root: string, template: string | null): string {
        const others = crews.load(storeOf(root))
        const ready = crews.templates().find(({ id }) => id === template)?.crew
        const crew = ready
          ? { ...ready, leader: here(ready.leader), members: ready.members.map(here) }
          : { ...Crew.default(), leader: AppConfig.defaultSeat(app.settings.get(), 'lead') }
        crew.name = freeName(text(ready ? `crewtpl.${template}` : 'crew.new_name'), others)
        save(root, crew)
        return crew.id
      },
      /** Folders and branches are named after a crew and its roles, so no two may be the same. */
      save(root: string, crew: Crew): void {
        if (crews.load(storeOf(root)).some(({ id, name }) => id !== crew.id && same(name, crew.name))) throw new Error(text('crew.name_taken', { name: crew.name }))
        const roles = [crew.leader, ...crew.members].map(({ role }) => role)
        const twice = roles.find((role, at) => roles.slice(0, at).some((other) => same(other, role)))
        if (twice !== undefined) throw new Error(text('crew.role_taken', { role: twice }))
        save(root, crew)
      },
      remove(root: string, id: string): void {
        crews.remove(storeOf(root), id)
        app.workspaces.get(root).ws.events.bump('crews')
      }
    },
    live: {
      all: snapshot<string, Crew[]>((root) => crews.load(storeOf(root)), (root, changed) => app.workspaces.find(root)?.ws.events.on('change', ({ domain }) => {
        if (domain === 'crews') changed()
      }) ?? (() => {}))
    }
  }
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** `Coder + reviewer 2`, when there is one already. */
function freeName(wanted: string, crews: readonly Crew[]): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? wanted : `${wanted} ${n}`
    if (!crews.some((crew) => same(crew.name, name))) return name
  }
}
