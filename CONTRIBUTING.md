# Contributing

```sh
pnpm install --frozen-lockfile
pnpm test                               # type check, then every test
pnpm --filter nogql-example-todos dev   # an example app
```

Coding agents: [AGENTS.md](AGENTS.md) has the rules for working in this repository.

## Running the tests

| Command | Runs |
| --- | --- |
| `pnpm test` | the type check, then every test: before a merge |
| `pnpm test:changed [base]` | the tests a change since `base` (default `origin/main`) can break, after a build: the test files changed, the tests importing a changed module, the tests reading a changed fixture, example, README, guide or doc by path (also through a helper, or by a name they build the path from), and the CLI and config contract tests every time. `--list` prints what it would run, and why; `--audit`, the files a change to which runs no test |
| `pnpm test:compiler` | the compiler's tests (no build needed: they import its sources) |
| `pnpm test:runtime` | the runtime's tests |
| `pnpm test:cli` | a build, then the CLI's tests |
| `pnpm test:plugins` | a build, then the Vite, unplugin and Next plugins' tests |
| `pnpm test:examples` | a build, then the examples' tests |
| `pnpm test:matrix` | the edit matrix: every kind of edit of every module of the soundness fixture and the shared app, on both backends, each step compiled as a dev server and as webpack would and compared with a cold build. Four files, one at a time, an hour or more each: run it alone on a quiet machine. Not part of `pnpm test`, which runs its fixed cut (`editMatrixCut.test.ts`). It is for a change to `build.ts`, to the compiler's dependency code (`dependsOf`, `affected`, `changes`, what `hostFor` records) or to a plugin's watch code; `pnpm test:changed` names it then, and does not run it |
| `pnpm exec vitest run <file> -t '<name>'` | one file, or one test, from the repository root |

A change to how tests run (a vitest config, a package's `package.json` or tsconfig, the lockfile) concerns every test: `pnpm test:changed` names it, and `pnpm test` is the run for it, as before a merge. The Next end-to-end test (`pnpm --filter nogql-example-next test:e2e`) is not part of `pnpm test`: run it when `packages/next`, the runtime's server or hydration modules, the plugins or `examples/next` change.

**Next to other test runs.** A run takes half the cores (`NOGQL_TEST_WORKERS`: a count, or a share such as `100%` on a machine of one's own), so two or three full runs on one machine each finish. A test's limit is a hang detector, ten times what it takes alone on a quiet machine (`vitest.shared.ts`), and a test whose speed is what it checks counts round trips or its own CPU time, never the time on the clock: a run beside others is slower, not red. On a laptop, keep it awake for a long run (`caffeinate -i -s pnpm test` on macOS): a sleep in the middle of one fails tests that were working.

## Compiler boundaries

When adding a data-flow rule, keep the syntax walk in [ModuleAnalysis](packages/compiler/src/analyze.ts).
Ask its `AnalysisHost` for facts about other files. [Compiler.hostFor](packages/compiler/src/compiler.ts)
records those dependencies so an edit invalidates the right modules. Keep the recursive
write calculation in [FieldWriteCycles](packages/compiler/src/field-writes.ts). It takes
summaries from each module and works without a checker. Only completed summaries belong
in the module cache. [SOUNDNESS.md](packages/compiler/SOUNDNESS.md) explains how to test
changes to call resolution and recursive analysis.

## Documentation

- [`README.md`](README.md): the pitch, a quick start and the map of the guide. Keep it short.
- [`docs/guide/`](docs/guide/): the full manual, one file per area. Its code samples are tests
  (see AGENTS.md).
- [`packages/cli/agents.md`](packages/cli/agents.md) and
  [`packages/cli/topics/`](packages/cli/topics/): the guide `nogql agents` prints for coding agents
  in an app, shipped with the CLI.
- [`skills/`](skills/): the installable skills for agents building apps.
- [`docs/`](docs/): the Pracht documentation site. From the repository root, run `pnpm docs:dev`
  to read it locally or `pnpm docs:build` to export it to `docs/dist/client/`.
