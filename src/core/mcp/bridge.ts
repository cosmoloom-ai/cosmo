import { childEnded, childEnv, ProcessTree, spawn, which } from '../process'
import type { Env } from '../providers'
import { reason } from '../util/paths'
import { type Bridged, bridge } from './http_bridge'
import { McpServer, type McpStore, Saved, vault } from './index'

/**
 * `cosmo mcp run <id>`: how an agent starts a server that has saved values, where it could only be given them in the open. The agent
 * runs this in place of the server; it reads the values from the keychain and starts the real command with them over the agent's own
 * environment, on the same stdin, stdout and stderr, or talks to the URL with them (`http_bridge`). So the values never reach the
 * agent's command line, environment or config.
 */

interface Plan {
  command: string
  args: string[]
  /** Laid over the agent's environment. */
  env: Env
}

/** What starts the server, or how it is reached. */
async function plan(server: McpServer): Promise<Plan | Bridged> {
  const keys = McpServer.savedKeys(server)
  const saved = keys.length ? await vault.get(server.id) : Saved.default()
  const values = keys.map((key): Env[number] => {
    const value = (server.transport === 'http' ? saved.headers : saved.env)[key]
    if (value === undefined) throw new Error(`the value of ${key} for ${server.name} is no longer in the keychain; set it again in Settings → MCP servers`)
    return [key, value]
  })
  if (server.transport === 'http') return { url: server.url, headers: Object.fromEntries(values) }
  return { command: server.command, args: server.args, env: values }
}

/**
 * Runs the server; resolves to its exit code. The agent stops a server by ending the process it started, this one, and the server must
 * go with it: on Unix this process becomes the server, on Windows a child ends with the process that started it.
 */
export async function run(store: McpStore, id: string): Promise<number> {
  const server = store.list().find((s) => s.id === id)
  if (!server) throw new Error(`Cosmo has no MCP server ${id} any more; start a new session to get the current list`)
  const planned = await plan(server)
  if ('url' in planned) return bridge(planned, process.stdin, process.stdout).then(() => 0)
  const { command, args, env } = planned
  const program = which(command)
  if (program === null) throw new Error(`${command} isn't installed on this computer`)
  if (process.platform !== 'win32') process.execve!(program, [command, ...args], childEnv(env))
  const child = spawn(command, args, { env, stdio: 'inherit' })
  if (child.pid !== undefined) ProcessTree.contain(child.pid, childEnded(child))
  return new Promise((done, fail) => {
    child.on('error', (e) => fail(new Error(`could not start ${command}: ${reason(e)}`)))
    child.on('exit', (code) => done(code ?? 1))
  })
}
