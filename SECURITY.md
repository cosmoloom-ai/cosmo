# Security

## Reporting a vulnerability

**Don't report vulnerabilities in public issues, pull requests or comments.** Report them
privately through GitHub:
[Security → Report a vulnerability](https://github.com/cosmoloom-ai/cosmo/security/advisories/new).

Include:

- the Cosmo version or `main` commit, and your system;
- the part affected: the desktop app, the `cosmo` CLI, its MCP server (`cosmo mcp serve`), the
  control API, the updater, plugins, or the web preview;
- a complete reproduction that works on the latest release or on `main`;
- what an attacker starts with and what they gain.

Remove tokens, keys and personal data from logs before you send them. AI-assisted research is
welcome when you have run the reproduction yourself. Reports without a working reproduction may be
closed.

## Scope

Cosmo runs terminals, coding agents and git with your own permissions, and agents run the
commands you or they choose. Something the same local user could already do is not a
vulnerability.

In scope, for example:

- tokens, API keys or other secrets Cosmo stores reaching a process, host or page that should not
  get them;
- another user or a remote party reaching Cosmo's control API, daemon or MCP server;
- commands or arguments injected through repository content: branch, file and folder names, or
  pull request and issue text;
- the updater installing anything other than a Cosmo release published in this repository;
- a web page in the preview gaining access beyond the page.

Out of scope: problems in the agents' own CLIs and in third-party services (report those to their
makers), unless Cosmo makes them worse; crashes with no security impact (open a normal issue).

## Supported versions

Only the latest release gets fixes. Fixes land on `main` and ship in the next release, credited in
the release notes unless you ask us not to name you.
