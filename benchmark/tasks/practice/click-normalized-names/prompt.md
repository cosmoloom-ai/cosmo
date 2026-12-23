With `token_normalize_func` two different option names can become the same name. For example, with `context_settings={"token_normalize_func": str.lower}`, the options `-v` (verbose) and `-V` (version) both become `-v`. Click then lets the last one win and says nothing: the other option can never be used, and the author of the program does not notice.

Please make this an error, raised when the arguments are parsed (for example by `cli.make_context("cli", [])`, whatever the arguments are):

    TypeError: The option names '-v' and '-V' both normalize to '-v'. Give them names that stay distinct after 'token_normalize_func'.

The names are given as they were declared, the one declared first comes first.

- It also applies to the on and off names of one boolean flag, such as `-s/-S`.
- Several spellings of the same option that become one name, such as `click.Option(["--Foo", "--foo"])`, are harmless and keep working.
- The very same spelling declared by two options keeps behaving as it does now: a `UserWarning` that the name is "used more than once", and the last declaration wins.
- Without a normalize function, names that differ only in case stay distinct options, as they are now.

Add an entry to `CHANGES.md`.

The dependencies are installed in `.venv`. `.venv/bin/python -m pytest` runs the tests.
