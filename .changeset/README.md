# Changesets

A changeset is a file in this folder that names the packages a change affects, the kind of version
bump it needs, and the line their changelogs get. Add one with `pnpm changeset`, in the same commit
as the change. [CONTRIBUTING.md](../CONTRIBUTING.md#publishing) says how changesets become a release.

- A change that someone installing an `@tactiql/*` package can notice needs one. Tests, examples,
  the docs site and refactors do not.
- Name the packages whose behaviour changed. All six are released together at one version
  (`fixed` in `config.json`), so one changeset releases them all.
- Write for someone scanning a release: one sentence saying what is now true for the app developer.
  Add a second only when it needs clarifying, and a short migration note for a breaking change.
  How it was found, tested or built belongs in the commit message.
- Before 1.0, a breaking change is a `minor` and everything else is a `patch`.
