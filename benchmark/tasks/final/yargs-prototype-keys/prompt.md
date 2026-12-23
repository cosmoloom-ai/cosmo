Options that happen to be named like a member of `Object.prototype` (`toString`, `valueOf`, `constructor` and so on) are not handled correctly by `.implies()` and `.conflicts()`.

1. A parser without any conflicts crashes when such an option is given. This should simply return an argv in which both are `true`:

   ```js
   yargs(['--toString', '--value-of']).parse()
   ```

2. Rules for such options are not enforced, or setting them up throws:

   ```js
   yargs(['--toString']).implies('toString', 'valueOf').parse()
   yargs(['--toString', '--valueOf']).conflicts('toString', 'valueOf').parse()
   ```

   The first should fail with the usual "Missing dependent arguments" message, the second with "Arguments toString and valueOf are mutually exclusive".

3. The same rules must also hold when a subcommand is run, as they do for options with ordinary names:

   ```js
   yargs(['sub', '--toString']).implies('toString', 'valueOf').command('sub', 'subcommand').parse()
   yargs(['sub', '--toString', '--valueOf']).conflicts('toString', 'valueOf').command('sub', 'subcommand').parse()
   ```

Please fix this. Behaviour for all other option names must stay as it is.

The dependencies are installed. `npm test` compiles the project and runs the tests.
