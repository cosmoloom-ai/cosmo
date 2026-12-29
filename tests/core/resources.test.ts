import { spawn } from 'node:child_process'
import path from 'node:path'
import { expect, it } from 'vitest'
import { commandLines, parsePs, parseStat, parseWindows, processTable, ProcessTable, usedPages, variables, type Process } from '../../src/core/process_table'
import { Sampler } from '../../src/core/resources'

const row = (pid: number, ppid: number, started = 0): Process => ({ pid, ppid, pgid: 0, tpgid: 0, name: '', started, cpu: 0, memory: 0 })

it('a tree is a process with all it started', () => {
  const table = new ProcessTable([row(1, 4), row(2, 1), row(3, 1), row(4, 3), row(9, 8)])
  expect(table.tree(1).sort()).toEqual([1, 2, 3, 4])
  expect(table.tree(9)).toEqual([9])
  // Windows: the parent ended and a later program got its id.
  expect(new ProcessTable([row(5, 1, 100), row(6, 5, 50)]).tree(5)).toEqual([5])
})

it('ps, /proc and Windows tell the same things', () => {
  const ps = `    1     0     1    0 Mon Dec 21 09:00:00 2026   1:35.69  22624 /sbin/launchd
  501     1   501  502 Tue Dec 22 10:00:01 2026  50:36.05   2784 /Applications/My App.app/Contents/MacOS/My App
`
  expect(parsePs(ps)).toEqual([
    { pid: 1, ppid: 0, pgid: 1, tpgid: 0, name: 'launchd', started: Date.parse('2026-12-21 09:00:00'), cpu: 95_690, memory: 22624 * 1024 },
    { pid: 501, ppid: 1, pgid: 501, tpgid: 502, name: 'My App', started: Date.parse('2026-12-22 10:00:01'), cpu: 3_036_050, memory: 2784 * 1024 }
  ])
  const stat = '42 (a (b) c) S 7 42 42 34816 43 4194304 100 0 0 0 150 50 0 0 20 0 9 0 1000 9999 25 18446744073709551615 1 1\n'
  expect(parseStat(stat, 5_000, 4096)).toEqual({ pid: 42, ppid: 7, pgid: 42, tpgid: 43, name: 'a (b) c', started: 15_000, cpu: 2_000, memory: 25 * 4096 })
  // Node names its first thread there, and is still looked for as `node`.
  for (const thread of ['node-MainThread', 'MainThread']) expect(parseStat(stat.replace('a (b) c', thread), 0, 4096)?.name).toBe('node')
  expect(parseStat('', 0, 4096)).toBeNull()
  expect(parseWindows('4 0 0 1234 5678 System\n100 4 1766000000000 20 4096 My App.exe\n')[1]).toMatchObject({ pid: 100, ppid: 4, started: 1766000000000, cpu: 20, memory: 4096, name: 'My App.exe' })
})

it('vm_stat counts what programs hold', () => {
  const text = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 5.\nPages active: 10.\nPages wired down: 3.\nPages occupied by compressor: 2.\n'
  expect(usedPages(text)).toBe(15 * 16384)
})

it('askers at the same moment share one listing', async () => {
  const [a, b] = await Promise.all([processTable(0), processTable(0)])
  expect(a).toBe(b)
  // A listing can take longer than the second it is good for by itself.
  expect(await processTable(60_000)).toBe(a)
  expect(await processTable(0)).not.toBe(a)
})

it('who asks for the processes now does not get a listing that began before', async () => {
  const early = processTable(0)
  await new Promise(setImmediate)
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' })
  try {
    const now = await processTable(0)
    expect(now).not.toBe(await early)
    expect(now.get(child.pid!)?.ppid).toBe(process.pid)
  } finally {
    child.kill()
  }
})

it.runIf(process.platform === 'win32')('Windows lists its programs, their parents and commands (P23)', async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)', 'said  twice', 'ünï'], { stdio: 'ignore' })
  try {
    const table = await processTable(0)
    expect(table.get(4)).toMatchObject({ name: 'System' })
    const one = table.get(child.pid!)!
    expect(one).toMatchObject({ ppid: process.pid, name: path.basename(process.execPath) })
    expect(Math.abs(one.started - Date.now())).toBeLessThan(20_000)
    expect(one.memory).toBeGreaterThan(1e6)
    const commands = await commandLines([child.pid!, 4, 999_999_996])
    expect([...commands.keys()]).toEqual([child.pid])
    expect(commands.get(child.pid!)).toMatch(/60_000.*said twice" ünï$/)
  } finally {
    child.kill()
  }
})

it('the app and what it started are measured', async () => {
  const sampler = new Sampler()
  expect(sampler.app().processes).toBe(0)
  const busy = spawn(process.execPath, ['-e', 'console.log("go"); while (true);'], { stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    await new Promise((go) => busy.stdout.once('data', go))
    await processTable(0)
    await sampler.refresh()
    expect(sampler.usage(busy.pid!)).toMatchObject({ cpu: 0, processes: 1 })
    // Until it has used time that shows, whatever the speed of this computer.
    const before = (await processTable()).get(busy.pid!)!.cpu
    while ((await processTable(0)).get(busy.pid!)!.cpu < before + 100);
    await sampler.refresh()
    const [one, app] = [sampler.usage(busy.pid!), sampler.app()]
    expect(one.cpu).toBeGreaterThan(1)
    expect(one.cpu).toBeLessThan(400)
    expect(app.processes).toBeGreaterThanOrEqual(2)
    expect(app.memory).toBeGreaterThan(one.memory)
    expect(sampler.name(busy.pid!)).toMatch(/node/i)
    const ended = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    await new Promise((go) => ended.once('exit', go))
    const commands = await commandLines([ended.pid!, busy.pid!])
    expect(commands.get(busy.pid!)).toContain('while (true)')
    expect(commands.has(ended.pid!)).toBe(false)
  } finally {
    busy.kill('SIGKILL')
  }
  const [used, total] = sampler.memory()
  expect(used).toBeGreaterThan(0)
  expect(used).toBeLessThanOrEqual(total)
  expect(sampler.usage(999_999_999).processes).toBe(0)
})

it('what is counted elsewhere is left out, and the heaviest is named', async () => {
  const child = spawn(process.execPath, ['-e', "const it = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(it.pid); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] })
  let worker = 0
  try {
    worker = Number(await new Promise<Buffer>((go) => child.stdout.once('data', go)))
    const sampler = new Sampler()
    await processTable(0)
    await sampler.refresh()
    expect(sampler.tree(child.pid!)).toEqual([child.pid, worker])
    expect(sampler.parent(worker)).toBe(child.pid)
    expect(sampler.usage(child.pid!).processes).toBe(2)
    expect(sampler.usage(child.pid!, new Set([worker]))).toMatchObject({ processes: 1, memory: (await processTable()).get(child.pid!)!.memory })
    expect(sampler.heaviest(process.pid)).not.toBe('')
    expect(sampler.heaviest(worker)).toBeNull()
    expect(sampler.load()).toBeGreaterThanOrEqual(0)
    expect(sampler.load()).toBeLessThanOrEqual(1)
    expect(sampler.tree(999_999_999)).toEqual([])
    expect(sampler.parent(999_999_999)).toBeNull()
  } finally {
    child.kill('SIGKILL')
    if (worker) process.kill(worker, 'SIGKILL')
  }
})

it.skipIf(process.platform === 'win32')('some variables of a program are read, and only those asked for', async () => {
  const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'ignore'], env: { COSMO_RUN_ID: 'run-7', COSMO_WORKSPACE: '/w', SECRET_TOKEN: 'hidden', XCOSMO_PANE_ID: 'no' } })
  try {
    await new Promise((go) => child.stdout.once('data', go))
    const ended = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    await new Promise((go) => ended.once('exit', go))
    const found = await variables([child.pid!, ended.pid!], ['COSMO_RUN_ID', 'COSMO_WORKSPACE', 'COSMO_PANE_ID'])
    expect(found.get(child.pid!)).toEqual({ COSMO_RUN_ID: 'run-7', COSMO_WORKSPACE: '/w' })
    expect(await variables([], ['COSMO_RUN_ID'])).toEqual(new Map())
  } finally {
    child.kill('SIGKILL')
  }
})
