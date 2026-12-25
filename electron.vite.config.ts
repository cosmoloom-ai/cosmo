import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

/** Programs that run in the app's own Node: the main process, the background core that keeps terminals alive, the `cosmo` command, what puts an update in place on Windows, what turns speech into text, what reads the code of the projects, what looks into their databases, what finds words in conversations. */
const programs = { index: 'src/main/main.ts', ptyd: 'src/core/ptyd/main.ts', cli: 'src/cmd/main.ts', replace: 'src/core/update/replace.ts', speech: 'src/core/voice/main.ts', knowledge: 'src/core/knowledge/worker.ts', databases: 'src/core/databases/worker.ts', chats: 'src/core/chat_search/worker.ts' }

/** The whole path: the build looks for it from here, the dev server from `src/renderer`. */
const page = resolve('src/renderer/window.html')

export default defineConfig({
  main: { build: { rollupOptions: { input: Object.fromEntries(Object.entries(programs).filter(([, file]) => existsSync(file))), output: { format: 'es', entryFileNames: '[name].js' } } } },
  preload: { build: { rollupOptions: { input: { window: 'src/preload/window.ts', page: 'src/preload/page.ts' }, output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
  renderer: { root: 'src/renderer', plugins: [react()], build: { rollupOptions: { input: page } } }
})
