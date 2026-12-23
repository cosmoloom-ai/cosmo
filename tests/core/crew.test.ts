import { folder, read, readJson, write } from './util/sandbox'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as crew from '../../src/core/crew'
import { Badge, Crew, Seat } from '../../src/core/crew'
import * as i18n from '../../src/core/i18n'
import { Store } from '../../src/core/store'

const made = (id: string, name = ''): Crew => ({ ...Crew.default(), id, name })
/** A workspace and its crew file. */
function workspace(saved?: object): { store: Store; file: string } {
  const root = folder('workspace')
  const file = path.join(root, '.cosmo', 'teams.json')
  if (saved) write(file, JSON.stringify(saved, null, 2))
  return { store: new Store(root), file }
}

describe('badges', () => {
  it.each([['c-1', 11, 3], ['c-2', 11, 1], ['c_abc', 8, 5], ['ö', 7, 4], ['', 2, 1]])('of %j are the same in every app', (id, icon, tone) => {
    expect(Badge.derived(id)).toEqual({ icon, tone })
  })

  it('of new crews never repeat the last one', () => {
    const badges: Badge[] = []
    for (let i = 0; i < 30; i++) {
      const badge = Badge.pick(`c-${i}`, badges)
      const last = badges.at(-1)
      expect([badge.icon === last?.icon, badge.tone === last?.tone], `crew ${i}`).toEqual([false, false])
      badges.push(badge)
    }
    expect(new Set(badges.slice(0, crew.BADGE_ICONS).map((badge) => badge.icon)).size, 'each its own icon while there are free ones').toBe(crew.BADGE_ICONS)
    expect(Badge.pick('c-x', badges)).toEqual(Badge.pick('c-x', badges))
  })

  it('stay with their crew', () => {
    const { store } = workspace()
    crew.upsert(store, made('c-a', 'A'))
    crew.upsert(store, made('c-b', 'B'))
    const [a, b] = crew.load(store)
    expect([a!.badge!.icon === b!.badge!.icon, a!.badge!.tone === b!.badge!.tone]).toEqual([false, false])
    crew.upsert(store, { ...a!, name: 'A2', badge: null })
    expect(crew.load(store).map((c) => [c.name, c.badge])).toEqual([['A2', a!.badge], ['B', b!.badge]])
  })

  it('of crews saved without one stay when another crew goes', () => {
    const { store } = workspace([0, 1, 2, 3, 4].map((i) => ({ id: `c-demo${i}`, name: `${i}` })))
    const before = crew.load(store)
    before.slice(1).forEach((c, i) => expect([c.badge!.icon === before[i]!.badge!.icon, c.badge!.tone === before[i]!.badge!.tone]).toEqual([false, false]))
    crew.remove(store, 'c-demo1')
    expect(crew.load(store)).toEqual(before.filter((c) => c.id !== 'c-demo1'))
  })
})

describe('the file', () => {
  it('reads values of a newer Cosmo as the default, and keeps an effort it has no word for: the agents say which there are', () => {
    const { store } = workspace([{
      id: 'c-1', name: 'c', workplace: 'cloud', leader: { effort: 'beyond', permission: 'yolo', agent: 'newcomer' }, members: [{ role: 'dev', effort: 'high', permission: 'plan' }]
    }])
    const [one] = crew.load(store)
    expect(one).toMatchObject({ name: 'c', workplace: 'shared', leader: { ...Seat.default(), effort: 'beyond' }, members: [{ role: 'dev', effort: 'high', permission: 'plan' }] })
    expect(one!.leader.permission, 'never more than the agent’s own settings').toBe('cli')
  })

  it('keeps what a newer Cosmo wrote into the other crews', () => {
    const other = { id: 'c-1', name: 'one', workplace: 'cloud', leader: { role: 'lead', effort: 'beyond' }, badge: { icon: 1, tone: 1 }, colour: 'red' }
    const { store, file } = workspace([other])
    crew.upsert(store, made('c-2', 'two'))
    expect(readJson(file)[0]).toEqual(other)
    crew.remove(store, 'c-2')
    expect(readJson(file)).toEqual([other])
  })

  it('that is damaged is not replaced', () => {
    const { store, file } = workspace()
    write(file, '[{ "id": ')
    expect(() => crew.upsert(store, made('c-1'))).toThrow()
    expect(() => read(file), 'kept aside').toThrow(/ENOENT/)
  })
})

it('keeps a member within its leader', () => {
  const team = { ...made('c'), leader: { ...Seat.default(), permission: 'plan' as const }, members: [{ ...Seat.default(), role: 'Dev', permission: 'full' as const }] }
  expect(Crew.effective(team, Crew.seat(team, 'dev')!).permission).toBe('plan')
  expect([Crew.seat(team, 'LEAD')?.role, Crew.seat(team, 'nobody')]).toEqual(['lead', null])
})

it('has templates to start from, each a crew of its own', () => {
  const [first, again] = [crew.templates(), crew.templates()]
  for (const { id, crew: team } of first) {
    const roles = [team.leader, ...team.members].map((seat) => seat.role)
    expect(new Set(roles).size, id).toBe(roles.length)
  }
  expect(new Set([...first, ...again].map((template) => template.crew.id)).size).toBe(first.length * 2)
  first[0]!.crew.members[0]!.role = 'changed'
  expect(crew.templates()).not.toEqual(first)
  expect(crew.templates()[0]!.crew.members[0]!.role).toBe('tests')
})

it('its templates say in both languages what a seat does, in English as agents read it', () => {
  const [en, tr] = [i18n.table('core', 'en'), i18n.table('core', 'tr')]
  for (const { id, crew: { leader, members } } of crew.templates()) {
    for (const { role, instructions } of [leader, ...members]) {
      expect(en[`crewtpl.${id}.${role}`], `${id} ${role}`).toBe(instructions)
      expect(tr[`crewtpl.${id}.${role}`], `${id} ${role}`).toBeTruthy()
    }
  }
})
