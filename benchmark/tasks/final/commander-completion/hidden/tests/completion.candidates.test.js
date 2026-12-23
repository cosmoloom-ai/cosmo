// Written for this benchmark; not part of Commander.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Argument, Command, Option } from '../index.js';

const values = (command, ...words) =>
  command.getCompletions(words).map(({ value }) => value);

function makeProgram() {
  const calls = [];
  const program = new Command('prog');
  program
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} })
    .option('-v, --verbose', 'say more')
    .addOption(new Option('--log <level>', 'what to log').choices(['info', 'error']))
    .addOption(new Option('--secret', 'not for everybody').hideHelp())
    .hook('preAction', () => calls.push('hook'));
  program
    .command('deploy')
    .alias('d')
    .summary('bring it up')
    .description('Brings the service up.\nTakes a while.')
    .addOption(
      new Option('-e, --env <name>', 'where to').choices(['prod', 'preview', 'staging']),
    )
    .addOption(
      new Option('-c, --color [when]', 'use colour').choices(['always', 'never']).default('always'),
    )
    .addOption(new Option('-t, --tag <names...>', 'tags').choices(['red', 'green', 'blue']))
    .option('-f, --force', 'do not\n  ask')
    .requiredOption('--by <person>', 'who does it')
    .addArgument(new Argument('<service>').choices(['api', 'web']))
    .addArgument(new Argument('[size]').choices(['small', 'big']))
    .action(() => calls.push('deploy'));
  program
    .command('pack')
    .description('pack files')
    .addArgument(new Argument('<kind...>').choices(['tar', 'zip']))
    .action(() => calls.push('pack'));
  program.command('inner', { hidden: true }).action(() => {});
  const db = program.command('db').description('the database');
  db.command('migrate').description('change it').action(() => {});
  db.command('dump').action(() => {});
  return { program, calls };
}

describe('subcommands and arguments', () => {
  test('subcommands in the order of the help, with descriptions', () => {
    assert.deepEqual(makeProgram().program.getCompletions(['']), [
      { value: 'deploy', description: 'bring it up' },
      { value: 'pack', description: 'pack files' },
      { value: 'db', description: 'the database' },
      { value: 'help', description: 'display help for command' },
    ]);
  });

  test('only what begins with the typed word', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'd'), ['deploy', 'db']);
    assert.deepEqual(values(program, 'x'), []);
    assert.deepEqual(values(program, 'D'), []);
  });

  test('hidden subcommands, aliases and options are not among them', () => {
    const found = values(makeProgram().program, '');
    assert.equal(found.includes('inner'), false);
    assert.equal(found.includes('d'), false);
    assert.equal(found.some((value) => value.startsWith('-')), false);
  });

  test('nested subcommands and their empty description', () => {
    assert.deepEqual(makeProgram().program.getCompletions(['db', 'd']), [
      { value: 'dump', description: '' },
    ]);
  });

  test('help(false) takes away the help command', () => {
    const { program } = makeProgram();
    program.helpCommand(false);
    assert.equal(values(program, '').includes('help'), false);
  });

  test('after the help command come the subcommands', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'help', 'd'), ['deploy', 'db']);
    assert.equal(values(program, 'help', '').includes('inner'), false);
  });

  test('arguments one after the other', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'deploy', ''), ['api', 'web']);
    assert.deepEqual(values(program, 'deploy', 'api', ''), ['small', 'big']);
    assert.deepEqual(values(program, 'deploy', 'api', 'small', ''), []);
  });

  test('a subcommand is found by its alias', () => {
    assert.deepEqual(values(makeProgram().program, 'd', 'w'), ['web']);
  });

  test('a variadic argument takes all that follow', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'pack', 'tar', 'zip', ''), ['tar', 'zip']);
  });

  test('subcommands and arguments of one command', () => {
    const program = new Command('prog').helpCommand(false);
    program.addArgument(new Argument('[mode]').choices(['fast', 'slow']));
    program.addArgument(new Argument('[target]').choices(['one', 'two']));
    program.command('status');
    program.action(() => {});
    assert.deepEqual(values(program, 's').sort(), ['slow', 'status']);
    assert.deepEqual(values(program, 'fast', ''), ['one', 'two']);
  });

  test('each value once', () => {
    const program = new Command('prog').helpCommand(false);
    program.addArgument(new Argument('[mode]').choices(['status', 'slow']));
    program.command('status');
    assert.deepEqual(values(program, 'st'), ['status']);
  });
});

describe('flags', () => {
  test('of the subcommand, its help option and its parents', () => {
    const { program } = makeProgram();
    assert.deepEqual(
      values(program, 'deploy', '-').sort(),
      [
        ...['-e', '--env', '-c', '--color', '-t', '--tag', '-f', '--force', '--by'],
        ...['-h', '--help', '-v', '--verbose', '--log'],
      ].sort(),
    );
  });

  test('with descriptions in one line and without the default value', () => {
    const { program } = makeProgram();
    assert.deepEqual(program.getCompletions(['deploy', '--co']), [
      { value: '--color', description: 'use colour' },
    ]);
    assert.deepEqual(program.getCompletions(['deploy', '--fo']), [
      { value: '--force', description: 'do not ask' },
    ]);
  });

  test('hidden options and a switched off help option are not among them', () => {
    const { program } = makeProgram();
    assert.equal(values(program, '-').includes('--secret'), false);
    program.helpOption(false);
    assert.equal(values(program, '-').includes('--help'), false);
  });

  test('an option which was given is left out', () => {
    const { program } = makeProgram();
    const left = values(program, 'deploy', '-f', '--env=prod', '-');
    for (const flag of ['-f', '--force', '-e', '--env']) {
      assert.equal(left.includes(flag), false, flag);
    }
    assert.equal(left.includes('--color'), true);
    assert.equal(values(program, '-v', 'deploy', '-').includes('--verbose'), false);
  });

  test('unless it is variadic', () => {
    assert.deepEqual(values(makeProgram().program, 'deploy', '--tag', 'red', '--ta'), ['--tag']);
  });

  test('of parents, not with positional options', () => {
    const program = new Command('prog').enablePositionalOptions().option('--global');
    program.command('sub').option('--local');
    assert.deepEqual(values(program, 'sub', '--').sort(), ['--help', '--local']);
    assert.deepEqual(values(program, '--').sort(), ['--global', '--help']);
  });

  test('not after the first argument with passThroughOptions', () => {
    const program = new Command('prog').enablePositionalOptions();
    program
      .command('run')
      .passThroughOptions()
      .option('--quiet')
      .addArgument(new Argument('<tool>').choices(['make']))
      .addArgument(new Argument('[args...]').choices(['--quick', 'all']))
      .action(() => {});
    assert.deepEqual(values(program, 'run', '--q'), ['--quiet']);
    assert.deepEqual(values(program, 'run', 'make', '--q'), ['--quick']);
  });

  test('not after --', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'deploy', '--', '-'), []);
    assert.deepEqual(values(program, 'deploy', '--', 'a'), ['api']);
    assert.deepEqual(values(program, 'deploy', '--', '--force', ''), ['small', 'big']);
  });
});

describe('values of options', () => {
  test('after the option, by long and short flag', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'deploy', '--env', ''), ['prod', 'preview', 'staging']);
    assert.deepEqual(values(program, 'deploy', '-e', 'pr'), ['prod', 'preview']);
    assert.deepEqual(values(program, 'deploy', '--by', ''), []);
  });

  test('after the option of a parent, before and behind the subcommand', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, '--log', ''), ['info', 'error']);
    assert.deepEqual(values(program, 'deploy', '--log', 'e'), ['error']);
    assert.deepEqual(values(program, '--log', 'info', 'pack', 't'), ['tar']);
  });

  test('in one word with the option', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'deploy', '--env=pr'), ['--env=prod', '--env=preview']);
    assert.deepEqual(values(program, 'deploy', '--color='), ['--color=always', '--color=never']);
    assert.deepEqual(values(program, 'deploy', '--force='), []);
    assert.deepEqual(values(program, 'deploy', '--nothing=a'), []);
  });

  test('given values are not taken for arguments', () => {
    const { program } = makeProgram();
    for (const words of [['--env', 'prod'], ['--env=prod'], ['-e', 'prod'], ['-eprod'], ['-fe', 'prod']]) {
      assert.deepEqual(values(program, 'deploy', ...words, ''), ['api', 'web'], words.join(' '));
    }
  });

  test('after combined short flags', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'deploy', '-fe', 's'), ['staging']);
    assert.deepEqual(values(program, 'deploy', '-vfe', 's'), ['staging']);
    assert.equal(values(program, 'deploy', '-fe', 'prod', '-').includes('--force'), false);
  });

  test('a required value may look like an option, an optional one not', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'deploy', '--by', '-f', 'a'), ['api']);
    assert.deepEqual(values(program, 'deploy', '--by', '--f'), []);
    assert.deepEqual(values(program, 'deploy', '--color', ''), ['always', 'never']);
    assert.deepEqual(values(program, 'deploy', '--color', '--fo'), ['--force']);
    assert.deepEqual(values(program, 'deploy', '--color', '-f', 'a'), ['api']);
  });

  test('of a variadic option, until the next option', () => {
    const { program } = makeProgram();
    assert.deepEqual(values(program, 'deploy', '--tag', 'red', ''), ['red', 'green', 'blue']);
    assert.deepEqual(values(program, 'deploy', '--tag', 'red', '--fo'), ['--force']);
    assert.deepEqual(values(program, 'deploy', '--tag', 'red', '-f', ''), ['api', 'web']);
    assert.deepEqual(values(program, 'deploy', '--tag', 'red', '--', ''), ['api', 'web']);
    assert.deepEqual(values(program, 'deploy', '--tag=red', ''), ['api', 'web']);
  });

  test('unknown options are ignored', () => {
    assert.deepEqual(values(makeProgram().program, 'deploy', '--what', '-x', 'api', 'b'), ['big']);
  });
});

describe('completions()', () => {
  test('is chainable and does not check', () => {
    const option = new Option('-u, --user <name>');
    const argument = new Argument('[file]');
    assert.equal(option.completions(['ann']), option);
    assert.equal(argument.completions(['one']), argument);
    const program = new Command('prog').addOption(option).addArgument(argument);
    program.action(() => {});
    assert.deepEqual(values(program, '--user', ''), ['ann']);
    assert.deepEqual(values(program, ''), ['one']);
    program.parse(['--user', 'zoe', 'two'], { from: 'user' });
    assert.equal(program.opts().user, 'zoe');
    assert.deepEqual(program.args, ['two']);
  });

  test('takes descriptions', () => {
    const program = new Command('prog').addArgument(
      new Argument('[size]').completions([{ value: 's', description: 'one\nmachine' }, { value: 'm' }, 'l']),
    );
    assert.deepEqual(program.getCompletions(['']), [
      { value: 's', description: 'one machine' },
      { value: 'm', description: '' },
      { value: 'l', description: '' },
    ]);
  });

  test('takes a function, which gets the typed part of the value', () => {
    const typed = [];
    const find = (text) => {
      typed.push(text);
      return ['alpha', 'beta', { value: 'almond', description: 'a nut' }];
    };
    const program = new Command('prog')
      .addOption(new Option('--name <name>').completions(find))
      .addArgument(new Argument('[name]').completions(find));
    assert.deepEqual(values(program, 'al'), ['alpha', 'almond']);
    assert.deepEqual(values(program, '--name', 'b'), ['beta']);
    assert.deepEqual(program.getCompletions(['--name=alm']), [
      { value: '--name=almond', description: 'a nut' },
    ]);
    assert.deepEqual(typed, ['al', 'b', 'alm']);
  });

  test('goes before choices()', () => {
    for (const option of [
      new Option('--size <n>').choices(['1', '2', '3']).completions(['2']),
      new Option('--size <n>').completions(['2']).choices(['1', '2', '3']),
    ]) {
      const program = new Command('prog').addOption(option);
      assert.deepEqual(values(program, '--size', ''), ['2']);
    }
  });

  test('a function that throws gives no candidates', () => {
    const program = new Command('prog').addArgument(
      new Argument('[name]').completions(() => {
        throw new Error('no network');
      }),
    );
    assert.deepEqual(program.getCompletions(['']), []);
  });
});

test('nothing is changed or called', () => {
  const { program, calls } = makeProgram();
  const deploy = program.commands[0];
  const before = JSON.stringify([program.opts(), deploy.opts(), program.args, deploy.args]);
  program.getCompletions(['--log', 'info', 'deploy', '-f', '--env', 'prod', 'api', '']);
  program.getCompletions(['deploy', '--env', 'wrong', 'nonsense', '--', '-', '']);
  assert.equal(JSON.stringify([program.opts(), deploy.opts(), program.args, deploy.args]), before);
  assert.deepEqual(calls, []);
  program.parse(['deploy', '--by', 'me', 'api'], { from: 'user' });
  assert.deepEqual(calls, ['hook', 'deploy']);
  assert.deepEqual(deploy.opts(), { by: 'me', color: 'always' });
});
