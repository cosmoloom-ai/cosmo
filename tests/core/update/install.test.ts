import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { folder, write } from '../util/sandbox'
import { choose, detectInstall, missingIn, platformKey, type Installed } from '../../../src/core/update/install'

/** Writes the files of an install below a new folder; returns the folder. */
function files(...names: string[]): string {
  const dir = folder('installed')
  for (const name of names) write(path.join(dir, name), 'x')
  return dir
}

describe('how Cosmo is installed', () => {
  it('a folder of its own', () => {
    const dir = files('cosmo', 'resources/app.asar')
    const program = path.join(dir, 'cosmo')
    for (const platform of ['linux', 'win32'] as const) expect(detectInstall({ program, platform })).toEqual({ kind: 'archive', root: dir, program })
    expect(fs.readdirSync(path.dirname(dir)).filter((name) => name.includes('probe'))).toEqual([])
  })

  it('a macOS app', () => {
    const dir = files('Cosmo.app/Contents/MacOS/Cosmo', 'Cosmo.app/Contents/Info.plist', 'Cosmo.app/Contents/Resources/app.asar')
    const program = path.join(dir, 'Cosmo.app/Contents/MacOS/Cosmo')
    expect(detectInstall({ program, platform: 'darwin' })).toEqual({ kind: 'archive', root: path.join(dir, 'Cosmo.app'), program })
  })

  it('an AppImage, only for a program inside its mounted image', () => {
    const mounted = files('cosmo', 'resources/app.asar')
    const appimage = path.join(files('Cosmo.AppImage'), 'Cosmo.AppImage')
    const program = path.join(mounted, 'cosmo')
    expect(detectInstall({ program, platform: 'linux', appimage, appdir: mounted })).toEqual({ kind: 'appimage', root: appimage, program: appimage })
    const outside = path.join(files('cosmo', 'resources/app.asar'), 'cosmo')
    expect(detectInstall({ program: outside, platform: 'linux', appimage, appdir: mounted })).toMatchObject({ kind: 'archive', program: outside })
  })

  it('a build that is not packaged is left alone', () => {
    expect(detectInstall()).toEqual({ kind: 'manual' })
    expect(detectInstall({ program: path.join(files('electron'), 'electron'), platform: 'linux' })).toEqual({ kind: 'manual' })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a place this user cannot write to is left alone', () => {
    const dir = files('app/cosmo', 'app/resources/app.asar')
    fs.chmodSync(dir, 0o555)
    try {
      expect(detectInstall({ program: path.join(dir, 'app/cosmo'), platform: 'win32' })).toEqual({ kind: 'manual' })
    } finally {
      fs.chmodSync(dir, 0o755)
    }
  })
})

describe('the download for an install', () => {
  const downloads = [
    ...['archive', 'appimage', 'dmg', 'deb'].map((kind) => ({ platform: platformKey(), kind, url: kind, sha256: '', size: 1 })),
    { platform: 'other-x86_64', kind: 'archive', url: 'other', sha256: '', size: 1 }
  ]
  const manifest = { version: '9.0.0', notes: '', published: null, downloads }

  it('is of its own kind and platform', () => {
    expect(platformKey()).toMatch(/^(macos|windows|linux)-(x86_64|aarch64)$/)
    const at = { root: '/x', program: '/x/cosmo' }
    expect(choose(manifest, { kind: 'archive', ...at })?.url).toBe('archive')
    expect(choose(manifest, { kind: 'appimage', ...at })?.url).toBe('appimage')
    expect(choose(manifest, { kind: 'manual' })).toBeNull()
    expect(choose({ ...manifest, downloads: downloads.slice(4) }, { kind: 'archive', ...at })).toBeNull()
  })

  it('must hold all the app needs to start', () => {
    const install: Installed = { kind: 'archive', root: '/apps/cosmo', program: '/apps/cosmo/cosmo' }
    expect(missingIn(files('cosmo', 'resources/app.asar'), install)).toBeNull()
    expect(missingIn(files('cosmo'), install)).toBe('resources/app.asar')
    expect(missingIn(files('resources/app.asar'), install)).toBe('cosmo')
  })
})
