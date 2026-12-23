import { publicCommands, shown, Usage } from './command'
import type { Context, Words } from './context'
import { SECTIONS } from './table'

/** Words to offer after a command that has no subcommands. */
const VALUES: Record<string, string[]> = {
  send: ['@all', '@idle', 'user'],
  status: ['working', 'waiting'],
  completion: ['bash', 'zsh', 'fish', 'powershell', 'elvish']
}

/** Every command, with what can follow it. */
function commands(): [name: string, next: string[]][] {
  const found = new Map<string, Set<string>>()
  for (const group of SECTIONS.flatMap((s) => s.groups)) {
    for (const command of publicCommands(group)) {
      const [name, next] = [shown(group.name), shown(command.name)].filter(Boolean).join(' ').split(' ')
      const known = found.get(name!) ?? new Set(VALUES[name!])
      if (next) known.add(next)
      found.set(name!, known)
    }
  }
  return [...found].map(([name, next]) => [name, [...next]])
}

type Script = (names: string[], groups: [name: string, next: string[]][]) => string

const bash: Script = (names, groups) => `# cosmo completions for bash: eval "$(cosmo completion bash)"
_cosmo() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=($(compgen -W "${names.join(' ')}" -- "$cur"))
    return
  fi
  case "\${COMP_WORDS[1]}" in
${groups.map(([name, next]) => `    ${name}) [ "$COMP_CWORD" -eq 2 ] && COMPREPLY=($(compgen -W "${next.join(' ')}" -- "$cur")) ;;\n`).join('')}  esac
}
complete -F _cosmo cosmo
`

const zsh: Script = (names, groups) => `#compdef cosmo
# cosmo completions for zsh: eval "$(cosmo completion zsh)"
_cosmo() {
  if (( CURRENT == 2 )); then
    compadd -- ${names.join(' ')}
    return
  fi
  case $words[2] in
${groups.map(([name, next]) => `    ${name}) (( CURRENT == 3 )) && compadd -- ${next.join(' ')} ;;\n`).join('')}  esac
}
compdef _cosmo cosmo
`

const fish: Script = (names, groups) => `# cosmo completions for fish: cosmo completion fish | source
complete -c cosmo -f -n '__fish_use_subcommand' -a '${names.join(' ')}'
${groups.map(([name, next]) => `complete -c cosmo -f -n '__fish_seen_subcommand_from ${name}' -a '${next.join(' ')}'\n`).join('')}`

const quoted = (words: string[]): string => words.map((word) => `'${word}'`).join(',')

const powershell: Script = (names, groups) => `# cosmo completions for PowerShell: cosmo completion powershell | Out-String | Invoke-Expression
Register-ArgumentCompleter -Native -CommandName cosmo -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $words = $commandAst.CommandElements | ForEach-Object { $_.ToString() }
  $subs = @{
${groups.map(([name, next]) => `    '${name}' = @(${quoted(next)})\n`).join('')}  }
  if ($words.Count -le 2 -and -not ($words.Count -eq 2 -and $wordToComplete -eq '')) { $list = @(${quoted(names)}) }
  else { $list = $subs[$words[1]] }
  $list | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }
}
`

const elvish: Script = (names, groups) => `# cosmo completions for elvish: eval (cosmo completion elvish | slurp)
set edit:completion:arg-completer[cosmo] = {|@words|
  var subs = [${groups.map(([name, next]) => `&${name}=[${next.join(' ')}]`).join(' ')}]
  if (== (count $words) 2) { put ${names.join(' ')} } elif (has-key $subs $words[1]) { all $subs[$words[1]] }
}
`

const SHELLS: Record<string, Script> = { bash, zsh, fish, powershell, pwsh: powershell, elvish }

export function completion(c: Context, { words: [shell] }: Words): void {
  const script = SHELLS[shell!]
  if (!script) throw new Usage(`unknown shell \`${shell}\`: bash, zsh, fish, powershell or elvish`)
  const all = commands()
  c.io.out(script(all.map(([name]) => name), all.filter(([, next]) => next.length > 0)))
}
