Please add shell completion to Commander: a program made with it should be able to complete its subcommands, options and values in bash, zsh, fish and PowerShell when the user presses Tab. No new dependencies.

## What to complete

`command.getCompletions(words)` returns the candidates as an array of `{ value, description }`. `words` are the words after the name of the program; the last one is being typed and may be `''`. It is of use on its own, for tests or other shells.

- Words before the last one are understood as `.parse()` understands them: subcommands by name or alias, options of this command and of its parents, values as `--env prod`, `--env=prod`, `-e prod` and `-eprod`, combined short flags as `-ve prod`, optional and variadic values, `--`, and the settings `enablePositionalOptions()` and `passThroughOptions()`. Unknown options are ignored.
- Where a value of an option is expected, the candidates are the values of this option and nothing else. For a word like `--env=pr` they contain the option: `--env=prod`.
- For a word that begins with `-` where options are possible, the candidates are the flags (short and long, each a candidate of its own) of this command, its help option included, and of its parents as far as they are recognised at this place. An option that was given already is left out, unless it is variadic.
- Otherwise the candidates are the names of the subcommands, as long as no argument was given, and the values of the argument that comes next (a variadic one takes all that follow). Options are not offered here. After the `help` command come the names of the subcommands.
- What is hidden in the help (`hideHelp()`, `{ hidden: true }`, `helpOption(false)`, `helpCommand(false)`) is not offered. Aliases are not offered, but they are understood.
- Only what begins with the typed word is returned, each value once, in the order of the help.
- `description` is what the help says about an option or subcommand (the summary, if there is one), in one line and without extras such as the default value, and `''` if there is nothing.
- It changes nothing in the command, calls no action or hook, and never throws because of what was typed.

The values of an option or argument are its `choices()`. For values that should be suggested but not checked there is a new method `completions()` on `Option` and `Argument`, chainable like the others: `.completions(['a', 'b'])`, `.completions([{ value: 'a', description: 'first' }])` or a function that gets the typed part of the value and returns such an array. It goes before `choices()`. If the function throws, there are no candidates.

## The scripts

- `program.completionCommand()` switches completion on: it adds a subcommand `completion <shell>`, with the description `print the script for shell completion`, which prints the script for `bash`, `zsh`, `fish` or `powershell`. `completionCommand('name')` gives it another name. Without this call, nothing about a program changes.
- `program.completionScript(shell)` returns the script as a string and throws an `Error` for another shell.

People load it with

```sh
eval "$(prog completion bash)"      # ~/.bashrc
eval "$(prog completion zsh)"       # ~/.zshrc, after compinit
prog completion fish | source       # ~/.config/fish/config.fish
prog completion powershell | Out-String | Invoke-Expression   # $PROFILE
```

- The scripts contain no list of candidates. They ask the program each time, so that `completions()` functions work. How they ask is up to you, but the program must not do or print anything else then: no action, no hook, no complaint about missing options or arguments, no other output. It must not be visible in the help or among the candidates.
- bash 3.2 is enough (macOS has no newer one), and the script needs no other package, such as bash-completion.
- `--env=pr` works in each shell, as do values with a colon (`db:migrate`) or a space, which ends up on the command line quoted, as one word.
- Descriptions are shown in zsh, fish and PowerShell.
- If there are no candidates, the shell completes file names as usual.
- Program names such as `my-prog` and `my.prog` work.

## Also

TypeScript declarations in `typings/index.d.ts` for everything new, a page `docs/shell-completion.md` with a link in the Readme, and tests.

The dependencies are installed. `node --test` runs the tests, `npm run check` checks types, style and formatting. fish and PowerShell are not installed on this computer.
