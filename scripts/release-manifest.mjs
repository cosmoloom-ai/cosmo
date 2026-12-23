// What a release needs beside its packages, for the app's own updates (src/core/update):
//
//   node scripts/release-manifest.mjs keygen <new file>
//     A new signing key: the private one in that file, the public one to add to resources/update-key.pub.
//
//   node scripts/release-manifest.mjs make <folder> <address> [notes.md]
//     For the packages of all platforms in <folder>, which the release will serve at <address>: writes latest.json (what
//     installed copies read), latest.json.sig (signed with the keys in COSMO_UPDATE_SIGNING_KEY) and SHA256SUMS.
//     Upload the packages first, then latest.json.sig, and latest.json last.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { createReadStream, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const SYSTEMS = { mac: 'macos', win: 'windows', linux: 'linux' }
const PROCESSORS = { x64: 'x86_64', x86_64: 'x86_64', amd64: 'x86_64', arm64: 'aarch64' }
// No `exe`: the Windows setup is for a first install only, an installed copy never runs it.
const KINDS = { 'tar.gz': 'archive', AppImage: 'appimage', dmg: 'dmg', deb: 'deb' }

const fail = (why) => {
  console.error(`release-manifest: ${why}`)
  process.exit(1)
}

/** The first word of each line that is neither empty nor a comment: a key in hex. */
const keysIn = (text) => text.split('\n').map((line) => line.trim().split(/\s+/)[0]).filter((word) => word && !word.startsWith('#'))
const publicHex = (key) => Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x, 'base64url').toString('hex')
/** An Ed25519 key from its 32 secret bytes, in the envelope Node reads. */
const privateKey = (hex) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(hex, 'hex')]), format: 'der', type: 'pkcs8' })

async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function keygen(file) {
  const { privateKey: key } = generateKeyPairSync('ed25519')
  const secret = Buffer.from(key.export({ format: 'jwk' }).d, 'base64url').toString('hex')
  writeFileSync(file, `# Cosmo's update signing key: keep it secret, and keep a copy. Its public key:\n# ${publicHex(key)}\n${secret}\n`, { mode: 0o600, flag: 'wx' })
  console.log(publicHex(key))
}

/** The signatures of `manifest`; null for an app without update keys. */
function signatures(manifest) {
  const known = keysIn(readFileSync('resources/update-key.pub', 'utf8'))
  const secrets = keysIn(process.env.COSMO_UPDATE_SIGNING_KEY ?? '')
  if (secrets.length === 0) return known.length === 0 ? null : fail('COSMO_UPDATE_SIGNING_KEY is not set, and the app takes no update without a signature')
  if (!secrets.every((secret) => /^[0-9a-f]{64}$/i.test(secret))) fail('COSMO_UPDATE_SIGNING_KEY holds a line that is no key')
  const keys = secrets.map(privateKey)
  if (!keys.some((key) => known.includes(publicHex(key)))) fail('none of the keys in COSMO_UPDATE_SIGNING_KEY is in resources/update-key.pub')
  return keys.map((key) => `${sign(null, manifest, key).toString('hex')}\n`).join('')
}

async function make(folder, address, notes) {
  const { version, productName } = JSON.parse(readFileSync('package.json', 'utf8'))
  const downloads = []
  const sums = []
  const own = ['latest.json', 'latest.json.sig', 'SHA256SUMS']
  for (const file of own) rmSync(path.join(folder, file), { force: true })
  const files = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
  for (const file of files.map((entry) => entry.name).sort()) {
    const hash = await sha256(path.join(folder, file))
    sums.push(`${hash}  ${file}\n`)
    const [, system, processor, kind] = /-(mac|win|linux)-(\w+)\.(tar\.gz|AppImage|dmg|deb)$/.exec(file) ?? []
    if (!kind) continue
    if (!file.startsWith(`${productName}-${version}-`)) fail(`${file} is not of version ${version}`)
    const platform = `${SYSTEMS[system]}-${PROCESSORS[processor] ?? fail(`${file}: unknown processor`)}`
    downloads.push({ platform, kind: KINDS[kind], file, url: `${address.replace(/\/+$/, '')}/${file}`, sha256: hash, size: statSync(path.join(folder, file)).size })
  }
  for (const { platform } of downloads) if (!downloads.some((d) => d.platform === platform && d.kind === 'archive')) fail(`no .tar.gz for ${platform}: installed copies could not update`)
  if (downloads.length === 0) fail(`no packages in ${folder}`)

  const published = `${new Date().toISOString().slice(0, 19)}Z`
  const manifest = Buffer.from(`${JSON.stringify({ schema: 3, version, published, notes: notes ? readFileSync(notes, 'utf8').trim() : '', downloads }, null, 2)}\n`)
  const signed = signatures(manifest)
  writeFileSync(path.join(folder, 'latest.json'), manifest)
  if (signed) writeFileSync(path.join(folder, 'latest.json.sig'), signed)
  sums.push(`${createHash('sha256').update(manifest).digest('hex')}  latest.json\n`)
  writeFileSync(path.join(folder, 'SHA256SUMS'), sums.join(''))
  console.log(`${downloads.length} packages of ${version}, ${signed ? 'signed' : 'NOT signed: resources/update-key.pub has no key'}`)
}

const [command, ...args] = process.argv.slice(2)
if (command === 'keygen' && args.length === 1) keygen(args[0])
else if (command === 'make' && (args.length === 2 || args.length === 3)) await make(...args)
else fail('usage: keygen <new file> | make <folder> <address> [notes.md]')
