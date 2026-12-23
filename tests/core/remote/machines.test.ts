import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { folder, read, readJson, write } from '../util/sandbox'
import { Machine, MachineStore } from '../../../src/core/remote'
import { parseTarget } from '../../../src/core/remote/machines'
import { parseFile } from '../../../src/core/remote/ssh_config'

const fresh = (): { store: MachineStore; file: string } => {
  const file = path.join(folder('machines'), 'machines.json')
  return { store: new MachineStore(file), file }
}

describe('a destination', () => {
  it.each<[string, string, number | null]>([
    ['workbox', 'workbox', null],
    [' ops@db.example:2222 ', 'ops@db.example', 2222],
    ['SSH://ops@db.example:2222/', 'ops@db.example', 2222],
    ['me@[fe80::2]:2022', 'me@fe80::2', 2022],
    ['[::1]', '::1', null],
    ['2001:db8::7', '2001:db8::7', null],
    ['a@b@host', 'a@b@host', null]
  ])('%s', (typed, target, port) => expect(parseTarget(typed)).toEqual({ target, port }))

  it.each(['', '-oProxyCommand=x', 'two words', '@host', 'user@', 'h:notaport', 'h:0', 'h:70000', 'h:', '[::1', '[::1]x', 'ssh://'])('"%s" is none', (typed) =>
    expect(() => parseTarget(typed)).toThrow(/is not (an SSH destination|a port)/)
  )
})

describe('the machines', () => {
  it('are added once, named and removed', () => {
    const { store, file } = fresh()
    const blocks = parseFile(write(path.join(folder('ssh'), 'config'), 'Host builder\n  HostName ci.example.org\n  User ci\n'))
    const a = store.addSsh('builder', null, blocks)
    expect(a).toMatchObject({ label: 'builder', enabled: true, id: expect.stringMatching(/^m-/) })
    expect(() => store.addSsh('ci@CI.example.org:22', null, blocks)).toThrow('which is already saved')
    const b = store.addSsh('other@ci.example.org', 'Builder', blocks)
    expect([b.label, Machine.host(b.target), Machine.describe(b)]).toEqual(['Builder (2)', 'ci.example.org', 'other@ci.example.org'])
    const w = store.addWsl('Debian', null)
    expect([Machine.isWsl(w), Machine.describe(w)]).toEqual([true, 'WSL · Debian'])
    expect(() => store.addWsl('debian', null)).toThrow('already saved as Debian')
    expect(() => store.addWsl('a/b', null)).toThrow('not the name of a WSL distro')

    expect(store.find('BUILDER')!.id).toBe(a.id)
    expect(store.find(b.id)!.label).toBe('Builder (2)')
    expect(() => store.rename(b.id, 'builder')).toThrow('already called')
    expect(() => store.rename(b.id, '  ')).toThrow('needs a name')
    expect(store.rename(b.id, 'Night builds').label).toBe('Night builds')
    expect(store.rename(b.id, 'night builds').label).toBe('night builds')
    expect(store.setEnabled('Night builds', false).enabled).toBe(false)

    store.remove('Night builds')
    expect(store.list()).toHaveLength(2)
    expect(() => store.remove('ghost')).toThrow('there is no machine "ghost"')
    expect(readJson(file)).toEqual({
      version: 2,
      machines: [
        { id: a.id, name: 'builder', ssh: { destination: 'builder' }, enabled: true },
        { id: w.id, name: 'Debian', wsl: { distro: 'Debian' }, enabled: true }
      ]
    })
  })

  it('keep their forwards, each port here once', () => {
    const { store, file } = fresh()
    const [a, b, w] = [store.addSsh('a', null, []), store.addSsh('b', null, []), store.addWsl('Debian', null)]
    store.addForward(a.id, { remote_port: 80, local_port: 8080, label: 'api' })
    expect(readJson(file).machines[0].forwards).toEqual([{ local: 8080, remote: 80, note: 'api' }])
    expect(() => store.addForward(b.id, { remote_port: 9000, local_port: 8080, label: null })).toThrow('8080 is forwarded already')
    expect(() => store.addForward(w.id, { remote_port: 80, local_port: 8081, label: null })).toThrow('already reach this computer')
    expect(store.find(a.id)!.forwards).toEqual([{ remote_port: 80, local_port: 8080, label: 'api' }])
    expect(store.removeForward(a.id, 8080).forwards).toEqual([])
  })

  it('of the earlier list keep their meaning', () => {
    const { store, file } = fresh()
    const odd = { id: 'm-4', label: 'odd', kind: 'telnet', target: 'old.example' }
    write(
      file,
      JSON.stringify([
        { id: 'm-1', label: 'box', kind: 'ssh', target: 'you@server', port: 2222, enabled: false, forwards: [{ remote_port: 80, local_port: 10080 }] },
        { id: 'm-2', label: 'Ubuntu', kind: 'wsl', distro: 'Ubuntu' },
        { id: 'm-3', label: 'plain', target: 'plain.example' },
        odd
      ])
    )
    const [box, ubuntu, plain, ...more] = store.list()
    expect(more).toEqual([])
    expect(box).toMatchObject({ port: 2222, enabled: false, forwards: [{ local_port: 10080 }] })
    expect(ubuntu).toMatchObject({ kind: 'wsl', distro: 'Ubuntu', enabled: true })
    expect(plain).toMatchObject({ kind: 'ssh', enabled: true })
    // The first change writes the present format, with what was not read as it was.
    store.rename('plain', 'Plain')
    expect(readJson(file)).toMatchObject({ version: 2, machines: [{ ssh: { port: 2222 } }, {}, { name: 'Plain' }, odd] })
    expect(store.list()).toHaveLength(3)
  })

  it('of a newer version are left alone', () => {
    const { store, file } = fresh()
    const newer = '{"version": 7, "machines": [{"id": "m-9"}]}'
    write(file, newer)
    expect(store.list()).toEqual([])
    expect(() => store.addWsl('Arch', null)).toThrow('newer Cosmo (format 7)')
    expect(read(file)).toBe(newer)
  })

  it('are not written when a change is refused', () => {
    const { store, file } = fresh()
    store.addSsh('a', null, [])
    store.addSsh('b', null, [])
    const before = read(file)
    expect(() => store.rename('a', 'B')).toThrow()
    expect(read(file)).toBe(before)
    expect(store.list().map((m) => m.label)).toEqual(['a', 'b'])
  })
})
