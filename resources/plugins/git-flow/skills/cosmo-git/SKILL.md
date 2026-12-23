---
name: cosmo-git
description: Branch, commit message and pull request conventions for Cosmo tasks and worktrees. Use before committing, opening a pull request or working in a task's worktree. Only in a Cosmo workspace (a .cosmo folder exists).
metadata:
  short-description: before you commit, open a pull request or work in a task's worktree
---

# cosmo-git

- **Branches:** a task's branch is `cosmo/<task-slug>`; a crew member's is `cosmo/<crew>/<role>`.
  Each lives in its own worktree folder outside the repository (Cosmo creates it). Work only in
  your own worktree; never edit another task's.
- **Commits:** small, coherent steps. Subject in the imperative, at most 72 characters; a blank
  line; a body that says why. Reference the requirement ids the change implements
  (`Refs: R-003, R-007`).
- **Never commit** secrets, credentials, `.env` files, or Cosmo's runtime folders (`.cosmo/bus`,
  `.cosmo/runs`, `.cosmo/worktrees`).
- **Before committing**, run the build and the tests that exist; add or update tests only where
  the change touches critical logic (business rules, data integrity, security and money paths,
  public APIs, complex algorithms) or fixes a bug (one regression test).
- **Pull requests:** title = the task title; body = what changed and why, the requirement ids,
  how it was verified, and anything the reviewer should look at first (the Manifest's Required
  rules that applied, risky spots). Keep them small enough to review in one sitting.
- **Never** force-push a shared branch, rewrite published history, or push to the default branch
  directly unless the user asked for it.
- **Checkpoints:** at meaningful moments (a slice done, a hypothesis confirmed, a blocker) publish
  a one-line status on your worktree's card: read it first with `cosmo worktree current`, then
  `cosmo worktree set --comment "what just happened; next step"`, and when the phase changes add
  `--workspace-status todo|in-progress|in-review|completed`.
- **Conflicts:** keep the work of both sides; never resolve by dropping the other side's change.
  Re-run the build and tests after resolving.
