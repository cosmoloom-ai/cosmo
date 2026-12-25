import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { folder, read, root, write } from '../util/sandbox'
import { tar } from '../../../src/core/process/tar'
import { platformKey, type Installed } from '../../../src/core/update/install'

/** What the stand-in for the app writes down when it is opened. */
export const opened = path.join(root, 'opened.json')

/** A copy of the app: its program notes that it ran, `app.asar` holds the version. */
export function writeCopy(dir: string, version: string): string {
  const program = write(path.join(dir, 'cosmo'), `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(opened)}, JSON.stringify({ version: '${version}', args: process.argv.slice(2), env: process.env }))\n`)
  fs.chmodSync(program, 0o755)
  write(path.join(dir, 'resources', 'app.asar'), version)
  return dir
}

/** An installed app of this version, in a folder of its own. */
export function installed(version = 'old'): Installed {
  const dir = writeCopy(path.join(folder('apps'), 'cosmo'), version)
  return { kind: 'archive', root: dir, program: path.join(dir, 'cosmo') }
}

/** The version of the copy in `dir`. */
export const versionIn = (dir: string): string => read(path.join(dir, 'resources', 'app.asar'))

/** `dir` as a release's `.tar.gz`; with `names`, only these files of it, without the folder. */
export function pack(dir: string, ...names: string[]): Buffer {
  const file = path.join(folder('packed'), 'app.tar.gz')
  execFileSync(tar(), ['-czf', file, '-C', ...(names.length > 0 ? [dir, ...names] : [path.dirname(dir), path.basename(dir)])])
  return fs.readFileSync(file)
}

export const newKey = (): { publicKey: KeyObject; privateKey: KeyObject } => generateKeyPairSync('ed25519')
export const publicLine = (key: KeyObject): string => Buffer.from(key.export({ format: 'jwk' }).x!, 'base64url').toString('hex')
export const signature = (key: KeyObject, manifest: string): string => `${sign(null, Buffer.from(manifest), key).toString('hex')}\n`
/** The key the test releases are signed with. */
export const key = newKey()

type Answer = string | Buffer | ((res: http.ServerResponse) => void)

export interface Published {
  version: string
  signed?: string | null
  published?: string | null
  notes?: string
  kind?: string
  /** What differs in the entry of the download. */
  download?: object
}

/** A release server on this computer. */
export class ReleaseServer {
  /** By path; anything else is not found. */
  readonly files = new Map<string, Answer>()
  readonly asked: { path: string; agent: string }[] = []
  url = ''
  private readonly server = http.createServer((req, res) => {
    const file = req.url!.split('?')[0]!
    this.asked.push({ path: file, agent: req.headers['user-agent'] ?? '' })
    const answer = this.files.get(file)
    if (answer === undefined) res.writeHead(404).end('<html>not here</html>')
    else if (typeof answer === 'function') answer(res)
    else res.end(answer)
  })

  static async start(): Promise<ReleaseServer> {
    const it = new ReleaseServer()
    await new Promise<void>((ready) => it.server.listen(0, '127.0.0.1', ready))
    it.url = `http://127.0.0.1:${(it.server.address() as AddressInfo).port}`
    Object.assign(process.env, { COSMO_RELEASES_URL: `${it.url}/releases`, COSMO_RELEASES_API: `${it.url}/api` })
    return it
  }

  stop(): void {
    this.server.closeAllConnections()
    this.server.close()
  }

  /** Puts a manifest at `folder`, and the package it names. */
  release(at: string, { version, signed, published = '2026-01-01T00:00:00Z', notes = 'News', kind = 'archive', download = {} }: Published, body: Buffer = Buffer.from('package')): string {
    const file = `/files/cosmo-${version}`
    this.files.set(file, body)
    const entry = { platform: platformKey(), kind, file: 'x', url: this.url + file, sha256: createHash('sha256').update(body).digest('hex'), size: body.length, ...download }
    const manifest = `${JSON.stringify({ schema: 3, version, published, notes, downloads: [entry] }, null, 2)}\n`
    this.files.set(`${at}/latest.json`, manifest)
    const line = signed === undefined ? signature(key.privateKey, manifest) : signed
    if (line === null) this.files.delete(`${at}/latest.json.sig`)
    else this.files.set(`${at}/latest.json.sig`, line)
    return manifest
  }

  /** The newest release of the stable channel. */
  stable(what: Published, body?: Buffer): string {
    return this.release('/releases/latest/download', what, body)
  }

  /** GitHub's list of releases: each with the files that were put at `/<tag>`. */
  list(releases: { tag: string; draft?: boolean; body?: string; published_at?: string }[]): void {
    const assets = (tag: string): object[] =>
      ['latest.json', 'latest.json.sig'].filter((name) => this.files.has(`/${tag}/${name}`)).map((name) => ({ name, browser_download_url: `${this.url}/${tag}/${name}` }))
    this.files.set('/api/releases', JSON.stringify(releases.map(({ tag, ...more }) => ({ tag_name: tag, draft: false, assets: assets(tag), ...more }))))
  }
}
