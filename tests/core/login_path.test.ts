import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { askShell, combinePaths, markers, pathBetweenMarkers } from '../../src/core/shells/login_path'
import { processAlive } from '../../src/core/pid'

describe.skipIf(process.platform === 'win32')('the PATH of the login shell', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-login-'))
  beforeAll(() => void vi.stubEnv('COSMO_HOME_DIR', root))
  afterAll(() => {
    vi.unstubAllEnvs()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('is only what stands between the markers', () => {
    const [begin, end] = markers('t1')
    expect(pathBetweenMarkers(`Welcome! PATH=/noise\n${begin}HOME=/home/u\0PATH=/opt/homebrew/bin:/usr/bin\0SHLVL=1\0${end}bye`, 't1')).toBe('/opt/homebrew/bin:/usr/bin')
    expect(pathBetweenMarkers(`${begin}PATH=/a\0${end}`, 'other')).toBeNull()
    expect(pathBetweenMarkers('fish: Unknown command', 't1')).toBeNull()
    expect(pathBetweenMarkers(`${begin}PATH=/a\0`, 't1')).toBeNull()
    expect(pathBetweenMarkers(`${begin}HOME=/h\0PATH=\0${end}`, 't1')).toBeNull()
  })

  it('comes first, and no folder twice', () => {
    expect(combinePaths('/opt/homebrew/bin:/usr/bin:/bin', '/usr/bin:/bin:/app/bin')).toBe('/opt/homebrew/bin:/usr/bin:/bin:/app/bin')
    expect(combinePaths('/a::/a', '')).toBe('/a')
    expect(combinePaths('', '/x:/y')).toBe('/x:/y')
  })

  /** A shell whose profile does `profile` first; it is never the user's own. */
  const shell = (name: string, profile: string): string => {
    const file = path.join(root, name)
    fs.writeFileSync(file, `#!/bin/sh\n[ "$1 $2 $3" = "-i -l -c" ] || exit 1\n${profile}\nPATH=/from/profile:$PATH; export PATH\neval "$4"\n`, { mode: 0o755 })
    return file
  }

  it('is asked of the shell', async () => {
    expect(await askShell(shell('chatty', 'echo "PATH=/noise"'), 10_000)).toMatch(/^\/from\/profile:/)
    expect(await askShell(shell('broken', 'exit 3'), 10_000)).toBeNull()
    expect(await askShell(path.join(root, 'missing'), 10_000)).toBeNull()
  })

  it('does not wait for what the profile leaves behind, and ends it', async () => {
    const pid = path.join(root, 'pid')
    const started = performance.now()
    expect(await askShell(shell('busy', `sleep 20 &\necho $! > '${pid}'`), 10_000)).toMatch(/^\/from\/profile:/)
    expect(performance.now() - started).toBeLessThan(5_000)
    await expect.poll(() => processAlive(Number(fs.readFileSync(pid, 'utf8'))), { timeout: 5_000 }).toBe(false)
  })

  it('is given up when the shell hangs', async () => {
    expect(await askShell(shell('hung', 'sleep 20'), 300)).toBeNull()
  })
})
