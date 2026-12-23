/**
 * Finds the projects in a workspace: files such as package.json, go.mod, platformio.ini or HDL sources give one suggestion per folder
 * with the presets that fit. Nothing is written; the user decides.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { mapLimit } from '../util/async'
import type { Preset } from './catalog'

/** A suggested project. */
export interface Suggestion {
  /** Its folder from the workspace's root on, never the root itself. */
  path: string
  name: string
  /** The best fit first. */
  presets: Preset[]
  /** The files that led to it. */
  markers: string[]
}

export interface Detected {
  /** What the root itself looks like. */
  root: Preset[]
  projects: Suggestion[]
}

const SKIPPED = new Set([
  'node_modules', 'vendor', 'dist', 'out', 'build', 'coverage', 'target', 'testdata', '__pycache__', 'venv', 'env', 'site-packages', 'bower_components',
])
const MAX_DEPTH = 4
const MAX_ENTRIES = 20_000
const MAX_PROJECTS = 40
/** Of a manifest that is read; more is no manifest. */
const MAX_BYTES = 512 * 1024
const AT_ONCE = 16

/**
 * The files of a workspace, `/` between folders, without hidden and generated folders. Folder by folder from the top down, so what is
 * near the root is there even when a big folder uses up the limit.
 */
export async function listFiles(root: string): Promise<string[]> {
  const files: string[] = []
  let seen = 0
  let level = ['']
  for (let depth = 0; depth <= MAX_DEPTH && level.length; depth++) {
    const listings = await mapLimit(level, AT_ONCE, (dir) => fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []))
    const next: string[] = []
    for (const [i, entries] of listings.entries()) {
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (++seen > MAX_ENTRIES) return files
        const rel = level[i] ? `${level[i]}/${entry.name}` : entry.name
        if (entry.isFile()) files.push(rel)
        else if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED.has(entry.name)) next.push(rel)
      }
    }
    level = next
  }
  return files
}

/** Suggests the projects of a workspace, without folders that are `taken` by one already. */
export async function detect(root: string, taken: (folder: string) => boolean): Promise<Detected> {
  const files = await listFiles(root)
  const read = await mapLimit(files.filter((f) => SAYS_MORE.test(nameOf(f))), AT_ONCE, async (file) => {
    const full = path.join(root, file)
    const text = await fs.stat(full).then((s) => (s.size > MAX_BYTES ? '' : fs.readFile(full, 'utf8'))).catch(() => '')
    return [file, text] as const
  })
  return suggest(files, new Map(read), taken)
}

// ---- what a file says --------------------------------------------------------

const PYTHON = /^(pyproject\.toml|setup\.py|Pipfile|environment\.ya?ml|requirements.*\.txt)$/
const EMBEDDED = /^(sdkconfig|platformio\.ini|west\.yml|prj\.conf|.*\.ioc)$/
/** Beside a CMakeLists.txt they say that it builds firmware. */
const FIRMWARE = /^(FreeRTOSConfig\.h|.*\.ld)$/
const FPGA = /^(hls_config\.cfg|.*\.(xpr|qpf|qsf))$/i
const HDL = /\.(v|sv|svh|vh|vhd|vhdl)$/i
/** Files whose text is read. */
const SAYS_MORE = new RegExp(`^(package\\.json|Cargo\\.toml|pubspec\\.yaml)$|${PYTHON.source}`)

/** Parts of an HDL design or a notebook project: the project is the folder above them. */
const HDL_PARTS = new Set(['rtl', 'hdl', 'src', 'tb', 'sim', 'verif', 'ip', 'hls', 'constraints', 'xdc', 'sources', 'design'])
const NOTEBOOK_PARTS = new Set(['notebooks', 'notebook', 'nb', 'experiments', 'exploration'])

const words = (...list: string[]): RegExp => new RegExp(`(?<![\\w-])(${list.join('|')})(?![\\w-])`, 'i')

const ML = words(
  'torch', 'pytorch', 'torchvision', 'tensorflow', 'tf-keras', 'keras', 'scikit-learn', 'sklearn', 'jax', 'flax', 'xgboost', 'lightgbm', 'catboost',
  'transformers', 'lightning', 'pytorch-lightning', 'onnxruntime', 'mlflow'
)
const PYTHON_WEB = words('fastapi', 'django', 'flask', 'starlette', 'aiohttp', 'sanic', 'litestar')
const COCOTB = words('cocotb')

function ofPython(text: string, notebooks: boolean): Preset[] {
  const web = PYTHON_WEB.test(text)
  const presets: Preset[] = []
  if (ML.test(text) || (notebooks && !web)) presets.push('ml')
  if (web) presets.push('web')
  if (COCOTB.test(text)) presets.push('fpga')
  return presets.length ? presets : ['library']
}

const CRATES: readonly (readonly [Preset, RegExp])[] = [
  ['desktop', words('gpui', 'tauri', 'eframe', 'iced', 'slint', 'winit')],
  ['web', words('axum', 'actix-web', 'rocket', 'warp', 'poem', 'tide')],
  ['embedded', words('cortex-m', 'cortex-m-rt', 'embassy-executor', 'esp-hal', 'embedded-hal')],
]

const NPM: readonly (readonly [Preset, readonly string[]])[] = [
  ['mobile', ['react-native', 'expo', '@capacitor/core', '@ionic/core', '@nativescript/core']],
  ['desktop', ['electron', '@tauri-apps/api', '@tauri-apps/cli']],
  [
    'web',
    ['next', 'express', 'fastify', 'koa', 'hono', '@nestjs/core', 'nuxt', '@sveltejs/kit', '@remix-run/node', '@angular/core', 'vite', 'react-dom', 'vue', 'svelte'],
  ],
]
/** Where a package has the page it serves. */
const PAGES = ['index.html', 'public/index.html', 'src/index.html', 'static/index.html', 'www/index.html']
const NPM_ML = ['@tensorflow/tfjs', '@tensorflow/tfjs-node', 'onnxruntime-node', 'onnxruntime-web']

/** `hasPage`: there is a page in it. That is an app without a framework, unless others import the package. */
function ofPackageJson(text: string, hasPage: boolean): Preset[] {
  let json: Record<string, unknown> | null
  try {
    json = JSON.parse(text) as Record<string, unknown> | null
  } catch {
    return ['library']
  }
  const names = new Set(['dependencies', 'devDependencies', 'peerDependencies'].flatMap((key) => Object.keys(json?.[key] ?? {})))
  const has = (packages: readonly string[]): boolean => packages.some((p) => names.has(p))
  const isImported = ['main', 'module', 'exports'].some((key) => json?.[key])
  const kind = NPM.find(([, packages]) => has(packages))?.[0] ?? (json?.bin ? 'cli' : hasPage && !isImported ? 'web' : 'library')
  return has(NPM_ML) ? [kind, 'ml'] : [kind]
}

// ---- suggestions -------------------------------------------------------------

const dirOf = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')))
const nameOf = (file: string): string => file.slice(file.lastIndexOf('/') + 1)
const suffix = (name: string): string => `*${name.slice(name.lastIndexOf('.')).toLowerCase()}`

/** A folder and all above it, the root (`''`) last. */
function upwards(dir: string): string[] {
  const out = [dir]
  for (let d = dir; d; ) out.push((d = dirOf(d)))
  return out
}

/** The nearest folder that is not one of `parts`. */
const above = (dir: string, parts: ReadonlySet<string>): string => upwards(dir).find((d) => !parts.has(nameOf(d).toLowerCase()))!

/** Suggestions from the files of a workspace; `texts` has the text of its manifests. */
export function suggest(files: readonly string[], texts: ReadonlyMap<string, string>, taken: (folder: string) => boolean): Detected {
  const found = new Map<string, { presets: Set<Preset>; markers: Set<string> }>()
  const add = (dir: string, presets: readonly Preset[], marker: string): void => {
    let at = found.get(dir)
    if (!at) found.set(dir, (at = { presets: new Set(), markers: new Set() }))
    for (const p of presets) at.presets.add(p)
    at.markers.add(marker)
  }
  const all = new Set(files)
  const notebooks = new Set(files.filter((f) => /\.ipynb$/i.test(f)).map((f) => above(dirOf(f), NOTEBOOK_PARTS)))
  const cmake = new Set(files.filter((f) => nameOf(f) === 'CMakeLists.txt').map(dirOf))
  const firmware = new Set(files.filter((f) => FIRMWARE.test(nameOf(f)) || EMBEDDED.test(nameOf(f))).flatMap((f) => upwards(dirOf(f))))
  const android: string[] = []

  for (const file of files) {
    const [dir, name] = [dirOf(file), nameOf(file)]
    const text = texts.get(file) ?? ''
    if (name === 'package.json') add(dir, ofPackageJson(text, PAGES.some((page) => all.has(dir ? `${dir}/${page}` : page))), name)
    // Flutter is for phones first; plain Dart is a library.
    else if (name === 'pubspec.yaml') add(dir, [/\bflutter\b/i.test(text) ? 'mobile' : 'library'], name)
    // The app is the folder above `src/main`, `src/debug`…
    else if (name === 'AndroidManifest.xml') android.push(dir.replace(/(^|\/)src\/[^/]+$/, ''))
    else if (name === 'go.mod') add(dir, ['web'], name)
    else if (name === 'Cargo.toml') {
      const program = all.has(dir ? `${dir}/src/main.rs` : 'src/main.rs')
      add(dir, [CRATES.find(([, crates]) => crates.test(text))?.[0] ?? (program ? 'cli' : 'library')], name)
    } else if (PYTHON.test(name)) add(dir, ofPython(text, notebooks.has(dir)), name)
    else if (name === 'CMakeLists.txt') {
      // The ones further in are parts of it.
      if (!upwards(dir).slice(1).some((d) => cmake.has(d))) add(dir, [firmware.has(dir) ? 'embedded' : 'library'], name)
    } else if (EMBEDDED.test(name)) add(dir, ['embedded'], name.endsWith('.ioc') ? '*.ioc' : name)
    else if (FPGA.test(name)) add(dir, ['fpga'], name === 'hls_config.cfg' ? name : suffix(name))
    else if (HDL.test(name)) add(above(dir, HDL_PARTS), ['fpga'], suffix(name))
  }
  for (const dir of notebooks) if (!found.get(dir)?.presets.has('ml')) add(dir, ['ml'], '*.ipynb')
  // In a Flutter or React Native app the Android project is a part of it.
  for (const dir of android) if (!upwards(dir).some((d) => d !== dir && found.get(d)?.presets.has('mobile'))) add(dir, ['mobile'], 'AndroidManifest.xml')
  // C or C++ beside an FPGA design is its HLS or host code, not a library.
  for (const { presets } of found.values()) if (presets.has('fpga')) presets.delete('library')

  const projects = new Map<string, Suggestion>()
  for (const [dir, { presets, markers }] of [...found].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!dir) continue
    // What adds nothing to the project around it is a part of that.
    const adds = (p: Suggestion): boolean => [...presets].some((x) => !p.presets.includes(x) && !(x === 'library' && p.presets.includes('fpga')))
    const around = upwards(dir).flatMap((d) => projects.get(d) ?? []).find((p) => !adds(p))
    if (around) around.markers = [...new Set([...around.markers, ...markers])]
    else if (!taken(dir)) projects.set(dir, { path: dir, name: nameOf(dir), presets: [...presets], markers: [...markers] })
  }
  return { root: [...(found.get('')?.presets ?? [])], projects: [...projects.values()].slice(0, MAX_PROJECTS) }
}
