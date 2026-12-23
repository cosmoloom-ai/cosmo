// Writes build/licenses/THIRD_PARTY_NOTICES.md: what Cosmo is made with and under which licence. Run it after a package changed:
//   node scripts/notices.mjs
// What is said by hand (fonts, logos, speech) is in scripts/notices/; the npm packages are found by themselves.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const NOTICES = path.join(ROOT, 'build/licenses/THIRD_PARTY_NOTICES.md')
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')
const manifestOf = (name) => {
  const file = path.join(ROOT, 'node_modules', name, 'package.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
}

/** The packages the source names. */
function* imported(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* imported(file)
    else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      for (const [, name] of fs.readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|createRequire\(import\.meta\.url\)\(|@import\s+)['"]((?:@[\w.-]+\/)?[\w.-]+)[^'"\n]*['"]/g)) yield name
    }
  }
}

/** Those and what they need themselves, by name. The tools that build and test Cosmo are not part of it. */
export function packages() {
  const { dependencies, devDependencies } = JSON.parse(read('package.json'))
  const known = { ...dependencies, ...devDependencies }
  const queue = [...new Set([...imported(path.join(ROOT, 'src')), ...Object.keys(dependencies)])].filter((name) => name in known && name !== 'electron')
  const found = new Map()
  for (const name of queue) {
    const manifest = manifestOf(name)
    if (!manifest || found.has(name)) continue
    found.set(name, manifest)
    queue.push(...Object.keys(manifest.dependencies ?? {}).filter((next) => !next.startsWith('@types/')))
  }
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : 1))
}

function licenceText(name) {
  const dir = path.join(ROOT, 'node_modules', name)
  const file = fs.readdirSync(dir).sort().find((entry) => /^(licen[cs]e|copying)([.-].*)?$/i.test(entry))
  return file ? fs.readFileSync(path.join(dir, file), 'utf8').replaceAll('\r\n', '\n').trim() : null
}
const homeOf = ({ homepage, repository }) => (homepage ?? (typeof repository === 'string' ? repository : repository?.url) ?? '').replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:/, 'https:')
const licenceOf = ({ license }) => (typeof license === 'string' ? license : license?.type) ?? 'see its text'
const fenced = (text) => `\`\`\`text\n${text}\n\`\`\``

export function notices() {
  const all = packages()
  // Many packages have the very same text.
  const texts = new Map()
  for (const { name } of all) {
    // Some packages of a family hold none; the others of the same authors do.
    const family = all.filter((other) => name.startsWith('@') && other.name.startsWith(`${name.split('/')[0]}/`))
    const text = licenceText(name) ?? family.map((other) => licenceText(other.name)).find(Boolean)
    if (!text) throw new Error(`${name} holds no licence text: write one in scripts/notices/texts.md`)
    texts.set(text, [...(texts.get(text) ?? []), name])
  }
  const fonts = [['Geist', 'Geist-OFL.txt'], ['JetBrains Mono', 'JetBrainsMono-OFL.txt'], ['Nerd Fonts', 'SymbolsNerdFont-LICENSE.txt']]
  return [
    read('scripts/notices/about.md').trim(),
    '## Packages from npm',
    all.map((one) => `- **${one.name}** ${one.version} (${licenceOf(one)}) ${homeOf(one)}`.trim()).join('\n'),
    '## Licence texts',
    ...fonts.map(([name, file]) => `### ${name}\n\n${fenced(read(`resources/assets/fonts/${file}`).trim())}`),
    read('scripts/notices/texts.md').trim(),
    ...[...texts].map(([text, names]) => `### ${names.join(', ')}\n\n${fenced(text)}`)
  ].join('\n\n') + '\n'
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) fs.writeFileSync(NOTICES, notices())
