import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const WINDOWS = process.platform === 'win32'

/** A shell for scripts of a test: on Windows the one that comes with git, with its tools (`sleep`, `stty`) on the PATH. */
export const SH = WINDOWS ? shellOfGit() : '/bin/sh'

function shellOfGit(): string {
  // `<git>/mingw64/libexec/git-core`
  const tools = path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../usr/bin')
  process.env.PATH = `${process.env.PATH};${tools}`
  return path.join(tools, 'sh.exe')
}

/** The id a script of `SH` prints for a program: git's shell numbers them in its own way on Windows. `which`: `$!`, `$$`. */
export const idOf = (which: string): string => (WINDOWS ? `$(cat /proc/${which}/winpid)` : which)

/** Kept between test files and runs: compiling takes a second. */
const temp = os.tmpdir()
let compiled: string | null = null

/** `launcher.cs` as a program. Every Windows has the compiler. */
export function launcher(): string {
  if (compiled) return compiled
  const source = fs.readFileSync(path.join(import.meta.dirname, 'launcher.cs'), 'utf8').replace('"NODE"', () => `@"${process.execPath}"`)
  const file = path.join(temp, `cosmo-launcher-${createHash('sha1').update(source).digest('hex').slice(0, 12)}.exe`)
  if (!fs.existsSync(file)) {
    const own = path.join(temp, `cosmo-launcher-${process.pid}-${Date.now()}`)
    fs.writeFileSync(`${own}.cs`, source)
    const frameworks = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET')
    const compiler = ['FrameworkArm64', 'Framework64', 'Framework'].map((name) => path.join(frameworks, name, 'v4.0.30319', 'csc.exe')).find((name) => fs.existsSync(name))
    if (!compiler) throw new Error(`no C# compiler in ${frameworks}`)
    execFileSync(compiler, ['/nologo', '/optimize', `/out:${own}.exe`, `${own}.cs`])
    fs.rmSync(`${own}.cs`)
    try {
      fs.renameSync(`${own}.exe`, file)
    } catch {
      // Another test file was first, and runs it.
      fs.rmSync(`${own}.exe`, { force: true })
    }
  }
  return (compiled = file)
}
