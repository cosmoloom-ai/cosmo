// Written for this benchmark; not part of Commander.
// Types a line and Tab into real shells and looks at the arguments that the program is started with.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Command, Option } from '../index.js';

const commander = pathToFileURL(path.resolve(import.meta.dirname, '..', 'index.js')).href;
const names = ['prog', 'my-prog', 'my.prog'];

const source = `import fs from 'node:fs';
import { Argument, Command, Option } from '${commander}';
const log = (what) => fs.appendFileSync(process.env.LOG, JSON.stringify(what) + '\\n');
const program = new Command(process.env.NAME);
program
  .requiredOption('--token <text>', 'needed', process.env.NO_TOKEN ? undefined : 'x')
  .hook('preAction', () => process.env.NO_TOKEN && log('hook'))
  .completionCommand();
program.command('deploy').description('bring it up')
  .addOption(new Option('--env <name>', 'where to').choices(['production', 'staging']))
  .argument('[service]')
  .action(() => log(process.argv.slice(2)));
program.command('db:migrate').action(() => log(process.argv.slice(2)));
program.command('db:dump').action(() => log(process.argv.slice(2)));
program.command('open').description('open a project')
  .addArgument(new Argument('<project>').completions(() => ['My Project', 'other:thing', process.env.EXTRA ?? 'plain']))
  .action(() => log(process.argv.slice(2)));
program.command('show').argument('<file>').action(() => log(process.argv.slice(2)));
program.parse();
`;

let dir;
let env;

before(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'completion-')));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.mkdirSync(path.join(dir, 'home'));
  const main = path.join(dir, 'main.mjs');
  fs.writeFileSync(main, source);
  for (const name of names) {
    const start = `#!/bin/sh\nNAME=${name} exec '${process.execPath}' '${main}' "$@"\n`;
    fs.writeFileSync(path.join(dir, 'bin', name), start, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(dir, 'home', 'unusual-name.txt'), '');
  env = {
    HOME: path.join(dir, 'home'),
    LANG: 'en_US.UTF-8',
    LOG: path.join(dir, 'log'),
    NO_COLOR: '1',
    PATH: [path.join(dir, 'bin'), '/usr/bin', '/bin', '/usr/local/bin'].join(':'),
    TERM: 'xterm',
  };
});

after(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (name, args) =>
  spawnSync(path.join(dir, 'bin', name), args, { env, encoding: 'utf8' });

const starts = {
  bash: { command: 'bash --norc --noprofile -i', setup: '' },
  zsh: { command: 'zsh -f -i', setup: 'autoload -Uz compinit; compinit -D -u; ' },
};

// Starts the shell in a terminal of its own, loads the script, types the lines and returns what was logged.
function type(shell, lines, name = 'prog') {
  const { command, setup } = starts[shell];
  fs.writeFileSync(env.LOG, '');
  const driver = path.join(dir, 'driver.zsh');
  fs.writeFileSync(
    driver,
    `zmodload zsh/zpty zsh/datetime
zpty -b shell '${command}'
expect() {
  local all= part
  local -F until=$(( EPOCHREALTIME + 20 ))
  while (( EPOCHREALTIME < until )); do
    if zpty -r -t shell part; then all+=$part; [[ $all == *$1* ]] && return 0
    else sleep 0.02; fi
  done
  print -r -- "$all"; return 1
}
zpty -w shell 'PS1="> "; ${setup}eval "$(${name} completion ${shell})"; echo READY$((40 + 2))'
expect READY42 || exit 3
sleep 0.1
while IFS= read -r line; do
  zpty -w -n shell "$line"$'\\n'
  expect XXX$((n += 1))XXX || exit 4
done < ${path.join(dir, 'lines')}
zpty -d shell
`,
  );
  const typed = lines.map((line, i) => `${line}; echo XXX$((0 + ${i + 1}))XXX`);
  fs.writeFileSync(path.join(dir, 'lines'), typed.join('\n') + '\n');
  const done = spawnSync('zsh', ['-f', driver], {
    cwd: env.HOME,
    env,
    encoding: 'utf8',
    timeout: 50_000,
  });
  assert.equal(done.status, 0, `${shell} did not answer:\n${done.stdout}\n${done.stderr}`);
  return fs
    .readFileSync(env.LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

for (const shell of ['bash', 'zsh']) {
  describe(shell, () => {
    test('the script has no mistakes in it', () => {
      const script = run('prog', ['completion', shell]).stdout;
      assert.notEqual(script, '');
      execFileSync(shell, ['-n'], { input: script, stdio: ['pipe', 'pipe', 'inherit'] });
    });

    test('subcommands, options and values', () => {
      assert.deepEqual(
        type(shell, ['prog dep\t', 'prog deploy --e\tst\t', 'prog dep\t--env=pro\tweb']),
        [
          ['deploy'],
          ['deploy', '--env', 'staging'],
          ['deploy', '--env=production', 'web'],
        ],
      );
    });

    test('names with a colon', () => {
      assert.deepEqual(type(shell, ['prog db:m\t', 'prog open oth\t']), [
        ['db:migrate'],
        ['open', 'other:thing'],
      ]);
    });

    test('values with a space are one word', () => {
      assert.deepEqual(type(shell, ['prog open My\t']), [['open', 'My Project']]);
    });

    test('the program is asked each time', () => {
      assert.deepEqual(type(shell, ['prog open pl\t', 'export EXTRA=later', 'prog open la\t']), [
        ['open', 'plain'],
        ['open', 'later'],
      ]);
    });

    test('file names, if there are no candidates', () => {
      assert.deepEqual(type(shell, ['prog show unus\t']), [['show', 'unusual-name.txt']]);
    });

    test('no action, no hook and no complaint while asking', () => {
      assert.deepEqual(type(shell, ['export NO_TOKEN=1', 'prog dep\t --token y']), [
        'hook',
        ['deploy', '--token', 'y'],
      ]);
    });

    for (const name of ['my-prog', 'my.prog']) {
      test(`a program called ${name}`, () => {
        assert.deepEqual(type(shell, [`${name} dep\t`], name), [['deploy']]);
      });
    }
  });
}

test('the script for fish', () => {
  const { stdout, status } = run('my-prog', ['completion', 'fish']);
  assert.equal(status, 0);
  assert.match(stdout, /complete\b.*(-c|--command)[ =]?\s*['"]?my-prog\b/);
  assert.doesNotMatch(stdout, /production|db:migrate/);
});

test('the script for PowerShell', () => {
  const { stdout, status } = run('my-prog', ['completion', 'powershell']);
  assert.equal(status, 0);
  assert.match(stdout, /Register-ArgumentCompleter\b[^\n]*-Native/i);
  assert.match(stdout, /my-prog/);
  assert.match(stdout, /CompletionResult/);
  assert.doesNotMatch(stdout, /production|db:migrate/);
});

test('completionScript() is what the subcommand prints', () => {
  const program = new Command('prog').completionCommand();
  for (const shell of ['bash', 'zsh', 'fish', 'powershell']) {
    const script = program.completionScript(shell);
    assert.equal(typeof script, 'string');
    assert.equal(run('prog', ['completion', shell]).stdout.trim(), script.trim());
  }
  assert.throws(() => program.completionScript('tcsh'), Error);
});

test('the subcommand is in the help and has choices, nothing else is to be seen', () => {
  const program = new Command('prog').completionCommand();
  assert.match(program.helpInformation(), /completion <shell> +print the script for shell completion/);
  assert.deepEqual(
    program.getCompletions(['']).map(({ value }) => value),
    ['completion', 'help'],
  );
  assert.deepEqual(
    program.getCompletions(['completion', '']).map(({ value }) => value).sort(),
    ['bash', 'fish', 'powershell', 'zsh'],
  );
  assert.deepEqual(
    program.getCompletions(['-']).map(({ value }) => value).sort(),
    ['--help', '-h'],
  );
  const other = new Command('prog').completionCommand('shell-setup');
  assert.deepEqual(
    other.getCompletions(['']).map(({ value }) => value),
    ['shell-setup', 'help'],
  );
});

test('completionCommand() is chainable and nothing changes without it', () => {
  const program = new Command('prog');
  assert.equal(program.completionCommand(), program);
  const plain = new Command('prog').addOption(new Option('--env <name>').choices(['a']));
  assert.deepEqual(plain.commands, []);
  assert.equal(run('prog', ['completion', 'tcsh']).status, 1);
});
