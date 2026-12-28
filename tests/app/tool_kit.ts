import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import { claude } from './agents'
import type { TestApp } from './harness'

/** An agent that starts the server Cosmo gave it, as Claude Code does, and calls the tools a test names in a file. */
export const AGENT = claude(`heard(async (text) => {
  if (text.startsWith('Use the tools')) {
    const given = args.find((arg) => arg.startsWith('--mcp-config=')).slice('--mcp-config='.length)
    const { command, args: argv, env } = JSON.parse(fs.readFileSync(given, 'utf8')).mcpServers.cosmo
    // On Windows it is a script, which goes through cmd.exe as with an agent.
    const windows = process.platform === 'win32'
    const words = windows ? [[command, ...argv].map((word) => '"' + word + '"').join(' '), []] : [command, argv]
    const server = spawn(...words, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env }, shell: windows })
    const waiting = new Map()
    require('readline').createInterface({ input: server.stdout }).on('line', (line) => { const { id, ...answer } = JSON.parse(line); waiting.get(id)?.(answer) })
    let next = 0
    const ask = (method, params) => new Promise((done) => { waiting.set(++next, done); server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: next, method, params }) + '\\n') })
    await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stand-in', version: '1' } })
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\\n')
    const folder = /in (\\S+)$/.exec(text.trim())[1]
    const busy = setInterval(() => process.stdout.write('.'), 500)
    for (let n = 0; ; n++) {
      const file = path.join(folder, String(n))
      while (!fs.existsSync(file)) await wait(25)
      const [method, params] = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!method) break
      fs.writeFileSync(file + '.new', JSON.stringify(await ask(method, params)))
      fs.renameSync(file + '.new', file + '.out')
    }
    clearInterval(busy)
    server.stdin.end()
    say('All tools were used.')
  } else if (text.includes('Wait for me')) {
    while (!fs.existsSync(path.join(process.cwd(), 'go'))) { process.stdout.write('.'); await wait(200) }
    say('I waited.')
  } else if (text.includes('Say more')) say('More words.')
  else {
    say('The rules are written.')
    process.stdout.write('The rules are written.\\r\\n> ')
  }
  await endTurn()
})`)

export interface Tools {
  /** The answer of the server to any request. */
  ask(method: string, params: object): Promise<any>
  /** What an agent reads after it called a tool. */
  tool(name: string, args?: object): Promise<string>
  /** The agent ends its turn. */
  end(): void
}

/** Starts the agent as the session `Lead` in the project's own folder. */
export async function useTools({ page, home }: TestApp, project: string, more: object = {}): Promise<Tools> {
  const steps = path.join(home, 'steps')
  fs.mkdirSync(steps)
  await page.evaluate(async ([root, prompt, more]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title: 'Lead', prompt, placement: 'main', ...more }])
    if ('error' in result) throw new Error(result.error.message)
  }, [path.join(home, project), `Use the tools in ${steps}`, more] as const)
  let n = 0
  const step = (what: unknown[]): string => {
    const file = path.join(steps, String(n++))
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(what))
    fs.renameSync(`${file}.tmp`, file)
    return file
  }
  const ask = async (method: string, params: object): Promise<any> => {
    const file = step([method, params])
    await expect.poll(() => fs.existsSync(`${file}.out`), { timeout: 60_000 }).toBe(true)
    return JSON.parse(fs.readFileSync(`${file}.out`, 'utf8'))
  }
  return {
    ask,
    async tool(name, args = {}) {
      const { result, error } = await ask('tools/call', { name, arguments: args })
      if (error) return `error: ${error.message}`
      const text = result.content.map(({ text }: { text: string }) => text).join('\n')
      return result.isError ? `failed: ${text}` : text
    },
    end: () => void step([null])
  }
}
