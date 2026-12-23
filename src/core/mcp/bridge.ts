import { childEnv, ProcessTree, spawn, which } from '../process'
import type { Env } from '../providers'
import { reason } from '../util/paths'
import { type McpStore, vault } from './index'

/**
 * `cosmo mcp run <id>`: how an agent starts a command server that has saved environment values. The agent runs this in place of the
 * server; it reads the values from the keychain and starts the real command with them over the agent's own environment, on the same
 * stdin, stdout and stderr. So the values never reach the agent's command line, environment or config.
 */

interface Plan {
  command: string
  args: string[]
  /** Laid over the agent's environment. */
  env: Env
}

/** What starts the server `id`. */
async function plan(store: McpStore, id: string): Promise<Plan> {
  const server = store.list().find((s) => s.id === id)
  if (!server) throw new Error(`Cosmo has no MCP server ${id} any more; start a new session to get the current list`)
  if (server.transport === 'http') throw new Error(`${server.name} is a URL server, not a command`)
  const saved = server.env_keys.length ? (await vault.get(id)).env : {}
  const env = server.env_keys.map((key): Env[number] => {
    const value = saved[key]
    if (value === undefined) throw new Error(`the value of ${key} for ${server.name} is no longer in the keychain; set it again in Settings → MCP servers`)
    return [key, value]
  })
  return { command: server.command, args: server.args, env }
}

/**
 * Runs the server; resolves to its exit code. The agent stops a server by ending the process it started, this one, and the server must
 * go with it: on Unix this process becomes the server, on Windows a child ends with the process that started it.
 */
export async function run(store: McpStore, id: string): Promise<number> {
  const { command, args, env } = await plan(store, id)
  const program = which(command)
  if (program === null) throw new Error(`${command} isn't installed on this computer`)
  if (process.platform !== 'win32') process.execve!(program, [command, ...args], childEnv(env))
  const child = spawn(command, args, { env, stdio: 'inherit' })
  if (child.pid !== undefined) ProcessTree.contain(child.pid)
  return new Promise((done, fail) => {
    child.on('error', (e) => fail(new Error(`could not start ${command}: ${reason(e)}`)))
    child.on('exit', (code) => done(code ?? 1))
  })
}
