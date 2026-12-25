import type { GlyphName } from './glyphs'

export type Tone = 'slate' | 'blue' | 'sky' | 'teal' | 'green' | 'lime' | 'yellow' | 'orange' | 'red' | 'pink' | 'violet' | 'indigo' | 'sand'
/** One of Cosmo's own drawings, or `@` and the name of a logo. */
export type Look = readonly [picture: GlyphName | `@${string}`, tone: Tone]
type Rows = readonly (readonly [...Look, names: string])[]

const table = (rows: Rows): ReadonlyMap<string, Look> => new Map(rows.flatMap(([picture, tone, names]) => names.split(' ').map((name) => [name, [picture, tone]] as const)))

/** By what comes after a dot of the name; the longest that is known counts. */
const ENDINGS = table([
  ['@typescript', 'blue', 'ts mts cts'], ['@typescript', 'teal', 'd.ts d.mts d.cts'], ['@javascript', 'yellow', 'js mjs cjs'], ['@react', 'sky', 'tsx jsx'],
  ['@vuedotjs', 'green', 'vue'], ['@svelte', 'orange', 'svelte'], ['@astro', 'orange', 'astro'], ['@html5', 'orange', 'html htm xhtml'],
  ['@css', 'violet', 'css pcss postcss'], ['@sass', 'pink', 'scss sass'], ['@less', 'blue', 'less'], ['@handlebarsdotjs', 'orange', 'hbs handlebars'], ['@coffeescript', 'sand', 'coffee'],
  ['@python', 'blue', 'py pyi pyw'], ['@jupyter', 'orange', 'ipynb'], ['@go', 'sky', 'go'], ['@rust', 'orange', 'rs'], ['@c', 'blue', 'c h'], ['@cplusplus', 'blue', 'cc cpp cxx hh hpp hxx'], ['@arduino', 'teal', 'ino'],
  ['@dotnet', 'violet', 'cs csx csproj sln vb'], ['@fsharp', 'sky', 'fs fsx fsproj'], ['@openjdk', 'red', 'java jar class'], ['@kotlin', 'violet', 'kt kts'], ['@scala', 'red', 'scala sbt sc'],
  ['@gradle', 'teal', 'gradle gradle.kts'], ['@clojure', 'green', 'clj cljs cljc edn'], ['@swift', 'orange', 'swift'], ['@xcode', 'blue', 'xcodeproj xcworkspace pbxproj xcconfig storyboard xib plist'],
  ['@c', 'indigo', 'm mm'], ['@dart', 'sky', 'dart'], ['@php', 'indigo', 'php phtml'], ['@ruby', 'red', 'rb erb rake'], ['@rubygems', 'red', 'gemspec'], ['@elixir', 'violet', 'ex exs eex heex'],
  ['@erlang', 'red', 'erl hrl'], ['@gleam', 'pink', 'gleam'], ['@haskell', 'violet', 'hs lhs'], ['@elm', 'sky', 'elm'], ['@purescript', 'slate', 'purs'], ['@ocaml', 'orange', 'ml mli'],
  ['@rescript', 'red', 'res resi'], ['@lua', 'indigo', 'lua luau'], ['@perl', 'indigo', 'pl pm'], ['@r', 'blue', 'r rmd'], ['@julia', 'violet', 'jl'], ['@zig', 'orange', 'zig zon'],
  ['@nim', 'yellow', 'nim nimble'], ['@crystal', 'slate', 'cr'], ['@v', 'blue', 'v vsh'], ['@vala', 'violet', 'vala vapi'], ['@fortran', 'violet', 'f f90 f95 for'], ['@racket', 'red', 'rkt'],
  ['@commonlisp', 'green', 'lisp lsp cl'], ['@solidity', 'slate', 'sol'], ['@webassembly', 'violet', 'wasm wat'], ['@nixos', 'sky', 'nix'], ['@vim', 'green', 'vim'],
  ['@godotengine', 'sky', 'gd tscn tres godot'], ['@unity', 'slate', 'unity prefab asmdef'], ['@unrealengine', 'slate', 'uproject uasset umap uplugin'], ['@blender', 'orange', 'blend'],
  ['@qt', 'green', 'qml ui qrc'], ['@cmake', 'blue', 'cmake'], ['chip', 'slate', 'asm s nasm hex elf uf2'], ['code', 'slate', 'groovy pas d tcl hx mat bas applescript'],
  ['code', 'orange', 'xml xsl xsd xaml wsdl'], ['code', 'pink', 'glsl wgsl hlsl vert frag metal shader'], ['code', 'teal', 'proto thrift avsc capnp'],
  ['terminal', 'green', 'sh bash zsh fish ksh nu command'], ['terminal', 'blue', 'ps1 psm1 psd1 bat cmd'],
  ['braces', 'yellow', 'json jsonc json5 jsonl ndjson geojson webmanifest'], ['@yaml', 'red', 'yaml yml'], ['@toml', 'sand', 'toml'], ['gear', 'slate', 'ini cfg conf config properties service desktop'],
  ['@graphql', 'pink', 'graphql gql'], ['@prisma', 'indigo', 'prisma'], ['@terraform', 'violet', 'tf tfvars hcl'], ['database', 'sky', 'sql ddl dml'], ['@sqlite', 'blue', 'db sqlite sqlite3 db3'],
  ['database', 'teal', 'parquet arrow feather dump bak db-wal db-shm'],
  ['@markdown', 'sky', 'md markdown mdx mdc'], ['@mermaid', 'pink', 'mmd mermaid'], ['nodes', 'violet', 'puml plantuml dot drawio excalidraw'], ['text', 'slate', 'txt rtf log out rst adoc org nfo srt vtt'],
  ['text', 'teal', 'tex bib cls sty'], ['text', 'blue', 'doc docx odt pages'], ['pdf', 'red', 'pdf ps eps'], ['table', 'green', 'csv tsv xls xlsx ods numbers'], ['slides', 'orange', 'ppt pptx odp'],
  ['book', 'green', 'epub mobi'], ['picture', 'teal', 'png jpg jpeg gif webp avif bmp tif tiff heic icns'], ['picture', 'yellow', 'ico'], ['shapes', 'orange', 'svg'], ['picture', 'blue', 'psd ai xcf raw'],
  ['@figma', 'pink', 'fig'], ['@sketch', 'yellow', 'sketch'], ['blocks', 'sky', 'obj stl gltf glb fbx usdz step'], ['video', 'pink', 'mp4 mov webm mkv avi m4v'], ['sound', 'violet', 'mp3 wav ogg flac m4a aac mid midi'],
  ['letter', 'red', 'ttf otf woff woff2 eot'], ['archive', 'sand', 'zip tar gz tgz bz2 xz 7z rar zst whl'], ['box', 'slate', 'exe msi dmg pkg deb rpm appimage dll so dylib a o lib bin dat node pyc iso'],
  ['@android', 'green', 'apk aab'], ['key', 'yellow', 'key pem crt cer der p12 pfx pub asc gpg jks keystore'], ['changes', 'teal', 'diff patch rej orig'], ['lock', 'sand', 'lock lockb'], ['nodes', 'slate', 'map'],
  ['sliders', 'yellow', 'env'], ['terminal', 'slate', 'history tmux'], ['globe', 'teal', 'po pot mo xlf arb strings url webloc']
])

/** By the whole name, or by its beginning up to a dot, which then stands here with that dot. */
const NAMES = table([
  ['@nodedotjs', 'green', 'package.json .nvmrc .node-version nodemon.json'], ['@npm', 'red', 'package-lock.json npm-shrinkwrap.json .npmrc .npmignore'], ['@yarn', 'blue', 'yarn.lock .yarnrc .yarnrc.'],
  ['@pnpm', 'yellow', 'pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.cjs'], ['@bun', 'sand', 'bun.lock bun.lockb bunfig.toml'], ['@deno', 'slate', 'deno.json deno.jsonc deno.lock'],
  ['@typescript', 'indigo', 'tsconfig.json tsconfig. jsconfig.json tsup.config.'], ['@vite', 'violet', 'vite.config. electron.vite.config.'], ['@vitest', 'green', 'vitest.config. vitest.workspace. vitest.setup.'],
  ['@jest', 'red', 'jest.config. jest.setup.'], ['flask', 'green', 'playwright.config. karma.conf. .mocharc. pytest.ini conftest.py tox.ini'], ['@cypress', 'teal', 'cypress.config. cypress.json'],
  ['@eslint', 'indigo', '.eslintrc .eslintrc. .eslintignore eslint.config.'], ['@prettier', 'pink', '.prettierrc .prettierrc. .prettierignore prettier.config.'], ['@biome', 'sky', 'biome.json biome.jsonc'],
  ['@stylelint', 'slate', '.stylelintrc .stylelintrc. stylelint.config.'], ['@webpack', 'sky', 'webpack.config. webpack.'], ['@rollupdotjs', 'red', 'rollup.config. rolldown.config.'], ['@esbuild', 'yellow', 'esbuild.config. esbuild.'],
  ['@oxc', 'sky', '.oxlintrc.json oxlint.json'], ['gear', 'yellow', 'babel.config. .babelrc .babelrc.'], ['@tailwindcss', 'sky', 'tailwind.config.'], ['@css', 'red', 'postcss.config. .postcssrc .postcssrc.'],
  ['@nextdotjs', 'slate', 'next.config. next-env.d.ts'], ['@nuxt', 'green', 'nuxt.config.'], ['@angular', 'red', 'angular.json .angular-cli.json'], ['@svelte', 'orange', 'svelte.config.'], ['@astro', 'orange', 'astro.config.'],
  ['@electron', 'sky', 'electron-builder. forge.config. electron-builder.yml'], ['@turborepo', 'pink', 'turbo.json'], ['@nx', 'blue', 'nx.json project.json'], ['@storybook', 'pink', '.storybook'],
  ['@docker', 'blue', 'dockerfile dockerfile. containerfile compose.yml compose.yaml docker-compose. docker-compose.yml .dockerignore'], ['@kubernetes', 'blue', 'kustomization.yaml kustomization.yml skaffold.yaml'],
  ['@helm', 'indigo', 'chart.yaml'], ['@nginx', 'green', 'nginx.conf'], ['@ansible', 'red', 'ansible.cfg playbook.yml'], ['@terraform', 'violet', '.terraform.lock.hcl'],
  ['@vercel', 'slate', 'vercel.json .vercelignore'], ['@netlify', 'teal', 'netlify.toml _redirects'], ['@cloudflare', 'orange', 'wrangler.toml wrangler.json wrangler.jsonc'], ['@firebase', 'orange', 'firebase.json .firebaserc firestore.rules'],
  ['@supabase', 'green', 'supabase.toml'], ['@gitlab', 'orange', '.gitlab-ci.yml'], ['@circleci', 'slate', '.circleci'], ['@dependabot', 'blue', 'dependabot.yml dependabot.yaml renovate.json .renovaterc'],
  ['@git', 'orange', '.gitignore .gitattributes .gitmodules .gitkeep .gitconfig .mailmap .git-blame-ignore-revs'], ['@github', 'slate', 'codeowners funding.yml'],
  ['@python', 'yellow', 'requirements.txt requirements-dev.txt pyproject.toml setup.py setup.cfg pipfile pipfile.lock .python-version manage.py'], ['@poetry', 'blue', 'poetry.lock poetry.toml'], ['@uv', 'pink', 'uv.lock uv.toml'],
  ['@ruff', 'lime', 'ruff.toml .ruff.toml'], ['@rust', 'sand', 'cargo.toml cargo.lock rust-toolchain rust-toolchain.toml rustfmt.toml clippy.toml'], ['@go', 'pink', 'go.mod go.sum go.work go.work.sum'],
  ['@ruby', 'red', 'gemfile gemfile.lock rakefile .ruby-version podfile podfile.lock fastfile'], ['@php', 'sand', 'composer.json composer.lock artisan'], ['@dart', 'teal', 'pubspec.yaml pubspec.lock analysis_options.yaml'],
  ['@gradle', 'teal', 'gradlew gradlew.bat gradle.properties'], ['@openjdk', 'orange', 'pom.xml mvnw mvnw.cmd'], ['@android', 'green', 'androidmanifest.xml'], ['@swift', 'red', 'package.swift package.resolved'],
  ['@cmake', 'blue', 'cmakelists.txt cmakepresets.json'], ['wrench', 'orange', 'makefile gnumakefile justfile taskfile.yml meson.build build build.bazel workspace module.bazel procfile'], ['@elixir', 'pink', 'mix.exs mix.lock'],
  ['@platformio', 'orange', 'platformio.ini'], ['@nixos', 'indigo', 'flake.nix flake.lock'], ['@vim', 'green', '.vimrc init.vim'], ['sliders', 'yellow', '.env .env. .envrc .flaskenv'], ['gear', 'slate', '.editorconfig .browserslistrc .tool-versions .watchmanconfig'],
  ['terminal', 'slate', '.bashrc .zshrc .profile .bash_profile .zprofile .zshenv .inputrc'], ['info', 'sky', 'readme readme.md readme.txt readme.rst readme.mdx'],
  ['scales', 'yellow', 'license license.md license.txt licence licence.md copying copying.lesser notice notice.md notice.txt'], ['clock', 'teal', 'changelog changelog.md changes changes.md history.md releases.md'],
  ['person', 'sky', 'authors authors.md contributors contributors.md contributing.md code_of_conduct.md maintainers.md'], ['shield', 'green', 'security.md'], ['robot', 'lime', 'agents.md robots.txt .cursorrules llms.txt'],
  ['@claude', 'orange', 'claude.md claude.local.md'], ['@googlegemini', 'blue', 'gemini.md'], ['planet', 'orange', 'cosmo.yaml cosmo.yml cosmo.json'], ['globe', 'orange', 'favicon.ico sitemap.xml'], ['box', 'slate', '.ds_store thumbs.db desktop.ini']
])

const FOLDERS = table([
  ['code', 'green', 'src source sources lib libs cmd'], ['flask', 'teal', 'test tests testing spec specs e2e fixtures mocks testdata'], ['book', 'blue', 'docs doc documentation wiki guides'],
  ['@nodedotjs', 'green', 'node_modules'], ['@git', 'orange', 'git githooks husky'], ['@github', 'slate', 'github'], ['@githubactions', 'blue', 'workflows'], ['@gitlab', 'orange', 'gitlab'], ['@circleci', 'slate', 'circleci'],
  ['gear', 'blue', 'vscode zed fleet'], ['@intellijidea', 'pink', 'idea'], ['gear', 'sand', 'config configs configuration settings conf etc'], ['@claude', 'orange', 'claude'], ['@googlegemini', 'blue', 'gemini'],
  ['robot', 'lime', 'agents agent codex cursor opencode ai bots models llm prompts'], ['planet', 'orange', 'cosmo'], ['bubble', 'sky', 'chat chats messages conversation comments'],
  ['box', 'orange', 'dist build out output target release releases bin next nuxt svelte-kit turbo'], ['box', 'sand', 'packages package modules vendor third_party deps dependencies crates pkg plugins extensions addons'],
  ['globe', 'sky', 'public static www web website site browser app-web'], ['globe', 'teal', 'locales locale i18n l10n lang langs languages translations messages-i18n'], ['picture', 'teal', 'images image img imgs pictures photos icons icon screenshots gallery'],
  ['palette', 'pink', 'styles style css scss sass theme themes design'], ['blocks', 'violet', 'components component widgets elements ui kit shared common blocks'], ['window', 'indigo', 'pages page views view screens screen layouts layout windows window routes-ui renderer frontend client'],
  ['window', 'sky', 'app apps desktop'], ['hook', 'pink', 'hooks hook'], ['star', 'yellow', 'features feature'], ['server', 'indigo', 'server servers backend api apis routes router controllers services service handlers middleware endpoints main'],
  ['chip', 'red', 'core kernel engine runtime native firmware hardware'], ['database', 'yellow', 'data db database databases migrations migration seeds sql storage store stores'], ['@typescript', 'blue', 'types typings interfaces'],
  ['wrench', 'orange', 'scripts script tools tool utils util helpers helper make'], ['terminal', 'green', 'terminal terminals shell shells cli commands command'], ['archive', 'yellow', 'assets asset resources resource res media archive archives backup backups'],
  ['letter', 'red', 'fonts font'], ['sound', 'violet', 'sounds sound audio music'], ['video', 'pink', 'videos video movies'], ['nodes', 'violet', 'diagrams diagram graph graphs flows workflows-cosmo orchestrator pipeline pipelines'], ['layers', 'sky', 'layers context contexts state redux'],
  ['clock', 'slate', 'tmp temp cache caches logs log history coverage nyc_output pytest_cache pycache mypy_cache ruff_cache runs'], ['gauge', 'lime', 'benchmark benchmarks bench perf performance metrics'], ['lock', 'red', 'auth security secrets certs keys private'],
  ['person', 'sky', 'users user accounts account profile people'], ['slides', 'lime', 'examples example demo demos samples sample playground templates template'], ['changes', 'green', 'diff review reviews patches changes'], ['cloud', 'sky', 'cloud infra infrastructure deploy deployment deployments'],
  ['@android', 'green', 'android'], ['@apple', 'slate', 'ios macos darwin mac'], ['@docker', 'blue', 'docker'], ['@kubernetes', 'blue', 'k8s kubernetes'], ['@helm', 'indigo', 'charts helm'], ['@terraform', 'violet', 'terraform'], ['@ansible', 'red', 'ansible'],
  ['@storybook', 'pink', 'storybook stories'], ['@cypress', 'teal', 'cypress'], ['@supabase', 'green', 'supabase'], ['@firebase', 'orange', 'firebase'], ['@flutter', 'sky', 'flutter'], ['@prisma', 'indigo', 'prisma'], ['@graphql', 'pink', 'graphql'],
  ['@python', 'blue', 'venv env site-packages'], ['@rust', 'orange', 'cargo'], ['@javascript', 'yellow', 'js javascript'], ['@react', 'sky', 'react'], ['@vuedotjs', 'green', 'vue'], ['@go', 'sky', 'internal'], ['@openjdk', 'red', 'java'], ['@kotlin', 'violet', 'kotlin']
])

const TEST = /(?:[._](?:test|spec|e2e)|^test_.+)\.([a-z]+)$/
/** What a test is written in shows in its colour. */
const TEST_TONES: Readonly<Record<string, Tone>> = { ts: 'blue', mts: 'blue', cts: 'blue', tsx: 'sky', jsx: 'sky', js: 'yellow', mjs: 'yellow', cjs: 'yellow', py: 'blue', go: 'sky', rb: 'red' }

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).toLowerCase()

/** What stands for a file, by its name and, for a few, by where it is. */
export function lookOfFile(path: string): Look {
  const name = nameOf(path)
  const known = NAMES.get(name)
  if (known) return known
  if (/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) return ['@githubactions', 'blue']
  if (/(^|\/)\.cosmo\/diagrams\/[^/]+\.json$/.test(path)) return ['nodes', 'violet']
  const test = TEST.exec(name)
  if (test) return ['flask', TEST_TONES[test[1]!] ?? 'teal']
  for (let at = name.lastIndexOf('.'); at > 0; at = name.lastIndexOf('.', at - 1)) {
    const look = NAMES.get(name.slice(0, at + 1))
    if (look) return look
  }
  for (let at = name.indexOf('.'); at >= 0; at = name.indexOf('.', at + 1)) {
    const look = ENDINGS.get(name.slice(at + 1))
    if (look) return look
  }
  return ['file', 'slate']
}

/** What is on a folder; null for a plain one. Dots and underscores around a name do not count: `.github`, `__tests__`. */
export const lookOfFolder = (path: string): Look | null => FOLDERS.get(nameOf(path).replace(/^[._]+|_+$/g, '')) ?? null

/** For the test: everything that is named above. */
export const ALL: readonly ReadonlyMap<string, Look>[] = [ENDINGS, NAMES, FOLDERS]
