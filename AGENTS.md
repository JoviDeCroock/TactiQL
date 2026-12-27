# AGENTS.md

TactiQL is a GraphQL client where components read data as plain objects and a compiler, built on
the TypeScript 7 type checker, writes the queries from what they read. pnpm monorepo, Node.js
22.18+, TypeScript 7 (`typescript` 7.1 rc or `tsrs`), Vitest. The README's
[Documentation](README.md#documentation) table maps the user guide in `docs/guide/`.

## Commands

Run everything from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build                                 # tsc -b; needed before a single CLI, plugin, example or runtime file
pnpm test:changed                          # while working: builds, runs the quick tests your change can break, a minute of them (--list says why)
pnpm test:ci                               # before a merge: every check, on GitHub, for the commit you are on; about four minutes
pnpm test                                  # the type check and the suite on this machine: slow, for when there is no GitHub
pnpm exec vitest run <file> -t '<name>'    # one file or one test (after pnpm build)
pnpm test:compiler                         # compiler only, no build needed
pnpm lint && pnpm fmt                      # oxlint, then oxfmt writes the format: before a commit (CI checks both)
pnpm knip                                  # files, exports and dependencies nothing uses: before a commit (CI checks it)
pnpm --filter tactiql-example-next test:e2e  # Next e2e, not in `pnpm test`; see below
```

[CONTRIBUTING.md](CONTRIBUTING.md#running-the-tests) lists every test command.

## Layout

- `packages/compiler/src/`: one folder per step: `schema/` (codegen), `checker/` (TypeScript),
  `analysis/` (follows reads), `link/` (documents), `compiler/` (a project over time),
  `diagnostics/` (codes and their fix recipes), `reports/`, `editor/`.
  [`packages/compiler/ARCHITECTURE.md`](packages/compiler/ARCHITECTURE.md) says what each holds.
  The analysis is one class, `ModuleAnalysis`, built as a chain with one subject per file. To find
  a method, grep for it: `git grep -n '  <name>(' packages/compiler/src`.
- `packages/runtime/src/`: runs compiled operations on urql (`react.ts`, `preact.ts`,
  `signals.ts`; server rendering in `react-server.ts`, `hydrate*.ts`, `hydration.ts`; the fixture
  client in `testing.ts`).
- `packages/cli/`: the `tactiql` command (`src/`, with the editor's language server, `tactiql
  lsp`, in `src/lsp/`), and `agents.md` plus `topics/`, the guide that `tactiql agents` prints
  for agents working in an app.
- `packages/{vite-plugin,unplugin,next}`: the compiler in bundlers.
- `packages/library-oracle/`: a test of the compiler, not published. Components hand a query's
  data to real libraries (tables, forms, stores, lodash, charts), and the libraries render them
  on recorded data, once with every field and once with what the compiler selects.
- `examples/`: eleven apps, each with tests; `docs/guide/`: the user guide; `docs/src/`: the docs
  site; `skills/`: skills for agents building apps; `scripts/test-changed.mjs`.

## The rule that matters most

The compiler must never fetch less than the code reads without saying so. A read it cannot
follow is a diagnostic (`TACTIQL1xxx`) with a fix, never a field that is silently missing at run
time. Treat any change that makes a read untracked as a correctness bug, not an optimization.
[`packages/compiler/SOUNDNESS.md`](packages/compiler/SOUNDNESS.md) lists every place the
analysis takes a call's function from the checker, as a row per method under a heading for its
file, and
`packages/compiler/test/soundnessSites.test.ts` holds that table to the code: a new site, also one
in a method that already has a row, changes the table's counts and needs a fixture that reaches it.
A method that moves to another file takes its row to that file's heading, with the same count.

## Tests

- A red test means the code is wrong. Limits are ten times a test's quiet time
  (`vitest.shared.ts`); timing tests count round trips or CPU time. A test that fails only under
  load is a bug in the test: make it count instead of raising its limit.
- A new test's limit is `compileLimit(seconds alone on a quiet machine)` from `vitest.shared.ts`
  (ten times that, at least 60 s), not a number of its own.
- New soundness fixtures go in `packages/compiler/test/fixtures/soundness/src/soundness/`, not in
  the shared app (`fixtures/app`), which every CLI and whole-project test compiles.
- Tests under `examples/next` must also pass `next build`'s type check, not only `tsc`.
- Run the Next e2e (`pnpm test:ci` does) when `packages/next`, the runtime's server or hydration modules, the plugins or
  `examples/next` change.
- After a change under `packages/compiler/src`, run `scaling.test.ts`, `editRequests.test.ts` and
  `checkerRequests.test.ts` (in `packages/compiler/test/`) whole. They count what the compiler
  asks the type checker; a count that went up is a finding to fix, not a number to record again.
- The edit matrix (`pnpm test:matrix`) is not part of `pnpm test`: it takes over three hours of runners. GitHub
  runs it each night on `main`. Run it yourself (`pnpm test:matrix:ci`) before a release, or when you must know
  before the merge about a change `pnpm test:changed` names it for. Otherwise merge, and look at the night's run. The cases it
  found are held by `packages/compiler/test/editMatrixCut.test.ts`, which `pnpm test` does run.
- A run defaults to at most four workers and half the cores. When several agents run full suites on one machine, set
  `TACTIQL_TEST_WORKERS=2`; never raise it above the default on a shared machine. On macOS wrap
  long runs in `caffeinate -i -s`: a sleep fails tests.

## Writing tests

Every test runs on every merge, on a shared machine. A test that cannot catch a bug no other test
catches costs CPU on each run and gives no extra safety, so do not add it.

- **No tautologies.** A test must be able to fail for some change to the code it covers. Do not
  assert what the test set up (a mock's return value, a fixture echoed back, a constant), do not
  compute the expected value with the code under test, and do not test test helpers. The
  exceptions are checks that prove a check can fail, like the oracle recorder or a snippet error
  sample.
- **No duplicates.** Before adding a test, find the tests that already cover the path: grep for
  the scenario, and run `pnpm test:changed --list` on the module you're changing. If another test
  covers the same path and assertion, extend that test or add nothing.
- **Run an axis only where it changes the outcome.** Use both checker backends where the
  checker's answers matter (analysis, incremental compiles), not for printing, the CLI or bundler
  glue. Use both React and Preact where the binding is what's tested, and every bundler where the
  bundler's own glue is. When you cut a cross product, say why in a comment at the
  `describe.each`.
- **Compile once.** Share a compiler or a compiled project across a file's tests (`beforeAll`, a
  module-level memo) unless a test edits it. Point a written project at the runtime stub
  (`runtimeStub` in `packages/compiler/test/projectRuntime.ts`), not the runtime's sources. Run
  the CLI in process (`packages/cli/test/in-process.ts`) unless the process boundary is under
  test. Keep generated projects as small as the behaviour needs.
- **Deleting a redundant test is a good change.** Name what still covers it in the commit
  message. Never delete the only test that catches an untracked read, and never delete a
  soundness fixture.

## Lint and format

- `.oxlintrc.json` holds the rules, among them those of `@aranlucas/oxlint-plugin-anti-slop`, and says why a rule is
  off. Fix what a rule finds. Where the rule is wrong for one place, disable it there and say why:
  `// oxlint-disable-next-line <rule> -- <reason>`.
- A `catch` that drops an error has a comment in its block that says why nobody needs it.
- The config lists the files that had `vi.mock` or `as unknown as` before the rules. Do not add a file; take one out
  when it no longer needs to be there.
- `oxfmt` formats the tests and benches of `packages/`, `scripts/` and the root. It leaves alone `packages/*/src`,
  whose lines tests count (`structure.test.ts`, the tables of `SOUNDNESS.md`), the fixtures, and `examples/`, whose
  lines the READMEs and the guide link to.
- `knip.jsonc` says how each workspace is reached. Delete what `pnpm knip` reports. Where something other than an
  import reaches it (a path in a string, a child process, a generated module), add it to that workspace's `entry`, or
  to an `ignore` list with a comment that says why.

## Docs are tests

- Every `ts`/`tsx` block in `README.md`, `docs/guide/*.md`, `packages/cli/agents.md` and
  `packages/cli/topics/*.md` is compiled (`packages/cli/test/snippets.test.ts`): the blocks under
  one `## ` heading are one project on the todos example's schema. `docs/guide/tutorial.md` is one app: a
  section adds to the files of those before it. Start a block with its file
  name (`// src/TodoList.tsx`); mark partial code ```` ```tsx fragment ```` and a sample that
  must fail ```` ```tsx error TACTIQL1010 ````. A `graphql` block must equal what `tactiql print`
  prints for its section.
- Two sections are mirrored and must stay equal: Patterns in `docs/guide/patterns.md` and
  `packages/cli/agents.md`; "Without `@defer`: a query of its own" in `docs/guide/later.md` and
  `packages/cli/topics/later-parts.md`, which also shows the test.
- `docs/guide/errors.md` must list every code in the registry. A new diagnostic needs a registry
  entry with its recipes (compiled by `packages/compiler/test/recipes.test.ts`) and a row there.
- Other tests read specific passages: the `<Later>` example in `docs/guide/later.md`, the request
  reasons table in `docs/guide/debugging.md`, the cost diff, the todos example's snapshot lines and the
  raised limit in `docs/guide/costs.md`, the "Costs to know" bullet in `docs/guide/queries.md`, the
  example links in `docs/guide/examples.md`. Edit those passages together with their code.
- The guide is for people with a task: a page opens with what the reader can do after it, leads with a
  sample that works, and keeps rare behaviour in a last `Details` section. Rework a passage instead of
  appending a sentence per edge case, and leave out how the runtime does it unless it changes what
  the reader writes or sees.
- A new guide file needs a row in `docs/guide/README.md` and in the README's table, and a place
  in the chain of "Next:" lines that end each file (`packages/cli/test/guide-links.test.ts`, which
  also checks every link, anchor and line range).
- After editing docs, run `pnpm test:changed`: it selects every test that reads the file you changed.
- `docs/` is public: the guide in `docs/guide/` and the site in `docs/src/` are written for app
  developers. No paths into `packages/*/src` or `packages/*/test`, test names, review notes or
  commit hashes there (`guide-links.test.ts` checks the paths); point at `examples/` instead.

## Writing

Docs, comments and commit messages are plain, concrete prose: say what the code does and what
the reader does next. Code samples must compile. Keep `README.md` to the pitch, quick start and
map; detail belongs in `docs/guide/`.

## Git

- Commit messages: `<area>: <what is now true>`, e.g. `compiler: a lookup of members by name
  depends on the modules it found again`. Commit in small steps.
- Other sessions push to `main` concurrently: `git fetch && git rebase origin/main` before every
  push, and check `git log main..origin/main` for overlapping work.
- A change that someone installing a package can notice brings a changeset in the same commit:
  `pnpm changeset --patch @tactiql/<name> -m '<what is now true for the app developer>'`, `--minor`
  for a breaking change. [`.changeset/README.md`](.changeset/README.md) says what belongs in one.
  Never edit a version or a `CHANGELOG.md` by hand: the release pull request does.
