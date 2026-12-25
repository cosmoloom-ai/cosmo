import { bin, folder, read, readJson, root, write } from './util/sandbox'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppConfig } from '../../src/core/config'
import { tar } from '../../src/core/process/tar'
import { AgentKind, detect } from '../../src/core/providers'
import { addedFrom, addOffer, type Offer, offers, offersFrom, removeDownloads } from '../../src/core/providers/agent_offers'
import { isOwn } from '../../src/core/providers/catalog'
import { forgetAgent, idFor, keepAgent, ownAgents } from '../../src/core/providers/own_agents'
import type { OwnAgent } from '../../src/core/providers/types'

const list = path.join(root, 'config/agents.json')
const junie: OwnAgent = { id: 'own:junie', name: 'Junie', command: 'junie', args: ['--acp=true'], env: [['QUIET', '1']], homepage: 'https://junie.example', offer: null }
const never = new AbortController().signal

beforeEach(() => ownAgents().forEach(({ id }) => forgetAgent(id)))
afterEach(() => void vi.unstubAllGlobals())

describe('agents the user adds', () => {
  it('stand behind those of the catalogue, connected and never in a terminal', () => {
    keepAgent(junie)
    expect(AgentKind.all().at(-1)).toBe('own:junie')
    expect(AgentKind.fromId('own:junie')).toBe('own:junie')
    expect(AgentKind.spec('own:junie')).toMatchObject({ name: 'Junie', command: 'junie', only_connected: true, connection: { protocol: 'acp', args: ['--acp=true'] }, list_models: { reply: 'acp', args: ['--acp=true'] } })
    expect(readJson(list).agents).toEqual([{ id: 'own:junie', name: 'Junie', command: 'junie', args: ['--acp=true'], env: { QUIET: '1' }, homepage: 'https://junie.example' }])
    const config = AppConfig.load()
    expect(AppConfig.provider(config, 'own:junie')).toMatchObject({ kind: 'own:junie', command: 'junie', env: new Map([['QUIET', '1']]) })
  })

  it('get ids of their own', () => {
    expect(['Junie', 'Käse & Brot 2', '!!!'].map(idFor)).toEqual(['own:junie', 'own:kase-brot-2', 'own:agent'])
    keepAgent(junie)
    expect(idFor('junie')).toBe('own:junie-2')
    expect(['own:x', 'own:', 'own:../x', 'own:A', 'codex'].map(isOwn)).toEqual([true, false, false, false, false])
  })

  it('that are gone keep their conversations: they become no other agent (F3)', () => {
    keepAgent(junie)
    forgetAgent('own:junie')
    expect(AgentKind.all()).not.toContain('own:junie')
    expect(AgentKind.from('own:junie')).toBe('own:junie')
    expect(AgentKind.label('own:junie')).toBe('junie')
    expect(AgentKind.from('from-a-newer-cosmo')).toBe('claude_code')
    // Settings that were read before still give an answer, and keep nothing of it.
    const config = AppConfig.default()
    expect(AppConfig.providerMut(config, 'own:junie')).toMatchObject({ kind: 'own:junie' })
    expect(config.providers.some(({ kind }) => kind === 'own:junie')).toBe(false)
    expect([AgentKind.isGone('own:junie'), AgentKind.isGone('codex')]).toEqual([true, false])
  })

  it('are looked for like the others', async () => {
    vi.stubEnv('PATH', bin)
    keepAgent(junie)
    expect(await detect.installedAgents(AppConfig.default())).not.toContain('own:junie')
    fs.chmodSync(write(path.join(bin, process.platform === 'win32' ? 'junie.cmd' : 'junie'), '#!/bin/sh\n'), 0o755)
    expect(await detect.installedAgents(AppConfig.default())).toContain('own:junie')
    vi.unstubAllEnvs()
  })

  it('a damaged entry costs only itself, and what a newer Cosmo wrote stays in the file (F3)', () => {
    const strange = [{ id: 'nonsense', command: 'x' }, { id: 'own:bare' }, { id: 'own:odd', command: 'odd', offer: 'odd@1' }, 7]
    write(list, JSON.stringify({ version: 9, agents: [...strange, { id: 'own:fine', command: 'fine', args: 'no list', icon: 'star', env: { A: '1' } }] }))
    forgetAgent('own:none')
    const fine: OwnAgent = { id: 'own:fine', name: 'fine', command: 'fine', args: [], env: [['A', '1']], homepage: '', offer: null }
    expect(ownAgents()).toEqual([fine])
    keepAgent({ ...fine, name: 'Finer', env: [] })
    expect(readJson(list)).toEqual({ version: 9, agents: [...strange, { id: 'own:fine', name: 'Finer', command: 'fine', args: [], homepage: '', icon: 'star' }] })
    write(list, JSON.stringify({ agents: [] }))
    forgetAgent('own:fine')
  })
})

const place = `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`
const entry = (id: string, distribution: object, more: object = {}): object => ({ id, name: id.toUpperCase(), version: '1.0.0', description: `About ${id}`, repository: `https://${id}.example`, license: 'MIT', distribution, ...more })
const only = (raw: object): Offer => offersFrom({ agents: [raw] })[0]!

describe('the registry of the protocol', () => {
  it('offers packages and downloads, and nothing that Cosmo has itself or cannot check', () => {
    const sha256 = 'a'.repeat(64)
    const found = offersFrom({
      version: '1.0.0', agents: [
        entry('pack', { npx: { package: '@x/pack@1.0.0', args: ['--acp'], env: { A: '1' } } }),
        entry('snake', { uvx: { package: 'snake==1.0.0' } }),
        entry('load', { binary: { [place]: { archive: 'https://load.example/load.tar.gz', cmd: './bin\\load', args: ['acp'], sha256 } } }),
        entry('unchecked', { binary: { [place]: { archive: 'https://x.example/x.zip', cmd: './x' } } }),
        entry('elsewhere', { binary: { 'plan9-mips': { archive: 'https://x.example/x.zip', cmd: './x', sha256 } } }),
        entry('plain-http', { binary: { [place]: { archive: 'http://x.example/x.zip', cmd: './x', sha256 } } }),
        entry('cursor', { npx: { package: 'c' } }), entry('../up', { npx: { package: 'c' } }), { id: 'broken' }, null
      ]
    })
    expect(found.map(({ id, start }) => [id, start && [start.command, ...start.args].join(' ')])).toEqual([
      ['pack', 'npx -y @x/pack@1.0.0 --acp'], ['snake', 'uvx snake==1.0.0'], ['load', 'bin/load acp'], ['unchecked', null], ['elsewhere', null], ['plain-http', null]
    ])
    expect(found[0]).toMatchObject({ name: 'PACK', about: 'About pack', version: '1.0.0', licence: 'MIT', homepage: 'https://pack.example', start: { env: [['A', '1']], archive: null } })
    expect(offersFrom({})).toEqual([])
  })

  it('that does not answer is named', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('', { status: 503 })))
    await expect(offers()).rejects.toThrow('cdn.agentclientprotocol.com: HTTP 503')
  })

  it('a package is added when its runner is here, and brought up to date in its place', async () => {
    vi.stubEnv('PATH', bin)
    const offer = only(entry('pack', { npx: { package: 'pack@1', args: ['--acp'] } }))
    await expect(addOffer(offer, never)).rejects.toThrow("PACK starts with npx, which isn't installed")
    fs.chmodSync(write(path.join(bin, process.platform === 'win32' ? 'npx.cmd' : 'npx'), '#!/bin/sh\n'), 0o755)
    expect(await addOffer(offer, never)).toBe('own:pack')
    expect(await addOffer(only(entry('pack', { npx: { package: 'pack@2', args: ['--acp'] } }, { version: '2.0.0' })), never)).toBe('own:pack')
    expect(ownAgents()).toMatchObject([{ id: 'own:pack', name: 'PACK', command: 'npx', args: ['-y', 'pack@2', '--acp'], offer: { id: 'pack', version: '2.0.0' } }])
    expect(addedFrom(offer)?.offer?.version).toBe('2.0.0')
    vi.unstubAllEnvs()
  })
})

describe('an agent that is a download', () => {
  /** An archive with one program, served in place of the web. */
  function served(text: string, name = 'load', inArchive = `bin/${name}`): { archive: string; sha256: string } {
    const dir = folder('archive')
    write(path.join(dir, inArchive), text)
    const file = path.join(folder('web'), 'load.tar.gz')
    expect(spawnSync(tar(), ['-czf', path.basename(file), '-C', dir, '.'], { cwd: path.dirname(file) }).status).toBe(0)
    const bytes = fs.readFileSync(file)
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(bytes)))
    return { archive: 'https://load.example/load.tar.gz', sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  const offer = (version: string, binary: object, cmd = './bin/load'): Offer => only(entry('load', { binary: { [place]: { cmd, args: ['acp'], ...binary } } }, { version }))
  const versions = (): string[] => fs.readdirSync(path.join(root, 'config/agents/load')).sort()

  it('is checked, unpacked in Cosmo’s folder and made to run; the last version stays for who still runs it', async () => {
    const id = await addOffer(offer('1.0.0', served('one')), never)
    const { command, args } = ownAgents()[0]!
    expect([id, args, read(command)]).toEqual(['own:load', ['acp'], 'one'])
    expect(command.startsWith(path.join(root, 'config/agents/load/v1.0.0'))).toBe(true)
    if (process.platform !== 'win32') expect(fs.statSync(command).mode & 0o111).toBe(0o111)
    await addOffer(offer('2.0.0', served('two')), never)
    expect(versions()).toEqual(['v1.0.0', 'v2.0.0'])
    await addOffer(offer('3.0.0', served('three')), never)
    expect(versions()).toEqual(['v2.0.0', 'v3.0.0'])
    expect(read(ownAgents()[0]!.command)).toBe('three')
    await removeDownloads('own:load')
    expect(fs.existsSync(path.join(root, 'config/agents/load'))).toBe(false)
  })

  it('stays in its own folder, whatever the registry calls its version (P4)', async () => {
    const other = write(path.join(root, 'config/agents/other/v1/program'), 'of another agent')
    for (const version of ['..', '.', '', '../other', '1/../..']) {
      await addOffer(offer(version, served(`version ${version}`)), never)
      const { command } = ownAgents()[0]!
      expect([read(command), path.relative(path.join(root, 'config/agents/load'), command).split(path.sep)[0]!.startsWith('v'), read(other)]).toEqual([`version ${version}`, true, 'of another agent'])
    }
    await removeDownloads('own:load')
  })

  it('that fails leaves the one of this version that is there, and one that was taken off the list meanwhile stays off', async () => {
    const one = served('one')
    await addOffer(offer('1.0.0', one), never)
    await expect(addOffer(offer('1.0.0', { ...one, sha256: 'b'.repeat(64) }), never)).rejects.toThrow('checksum mismatch')
    expect([read(ownAgents()[0]!.command), versions()]).toEqual(['one', ['v1.0.0']])
    const adding = addOffer(offer('2.0.0', served('two')), never)
    forgetAgent('own:load')
    await expect(adding).rejects.toThrow('the list of agents changed while LOAD was fetched')
    expect([ownAgents(), fs.existsSync(path.join(root, 'config/agents/load'))]).toEqual([[], false])
  })

  it('that is another one than the registry says, or without its program, leaves nothing behind', async () => {
    const good = served('one')
    await expect(addOffer(offer('1.0.0', { ...good, sha256: 'b'.repeat(64) }), never)).rejects.toThrow('checksum mismatch')
    await expect(addOffer(offer('1.0.0', good, './bin/other'), never)).rejects.toThrow('the download has no bin/other')
    await expect(addOffer(offer('1.0.0', good, '../../../../elsewhere'), never)).rejects.toThrow('is not in its download')
    expect([ownAgents(), versions()]).toEqual([[], []])
  })

  it.runIf(process.platform !== 'win32')('cannot lead out of its folder by a link', async () => {
    const dir = folder('archive')
    fs.symlinkSync('/bin/sh', path.join(dir, 'load'))
    const file = path.join(folder('web'), 'load.tar.gz')
    spawnSync(tar(), ['-czf', file, '-C', dir, '.'])
    const bytes = fs.readFileSync(file)
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(bytes)))
    await expect(addOffer(offer('1.0.0', { archive: 'https://load.example/load.tar.gz', sha256: createHash('sha256').update(bytes).digest('hex') }, './load'), never)).rejects.toThrow('the download has no load')
  })
})
