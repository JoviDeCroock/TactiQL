# Contributing

```sh
pnpm install --frozen-lockfile
pnpm test:changed                       # the quick tests your change can break
pnpm --filter tactiql-example-todos dev   # an example app
```

Coding agents: [AGENTS.md](AGENTS.md) has the rules for working in this repository.

## Running the tests

| Command | Runs |
| --- | --- |
| `pnpm test:ci` | every check of CI on GitHub's machines, for the commit you are on: before a merge without a pull request (a pull request runs the same). It pushes the commit to a branch `ci/<commit>`, says how each job ended, prints the log of one that failed and removes the branch. When a run of that commit is going or has ended, it shows that one; `--again` starts another. About four minutes, and nothing runs here |
| `pnpm test` | the type check, then every test, on this machine: twenty minutes and more |
| `pnpm test:changed [base]` | the quick tests a change since `base` (default `origin/main`) can break, after a build: of all it selects, the quickest that take a minute together on a quiet machine (less when the load average is over the number of cores, down to a quarter), and the test files the change edits. It names those it leaves to CI; `--all` runs them here too. It selects the test files changed, the tests importing a changed module, the tests reading a changed fixture, example, README, guide or doc by path (also through a helper, or by a name they build the path from), the tests reading a changed source module as text (they join their package's `src` directory and name it), and the CLI and config contract tests every time. `--list` prints what it would run, and why; `--audit`, the files a change to which runs no test; `--changed=a,b` takes those files as the change in place of git's |
| `pnpm test:compiler` | the compiler's tests (no build needed: they import its sources) |
| `pnpm test:runtime` | build the runtime, then run its tests |
| `pnpm test:cli` | a build, then the CLI's tests |
| `pnpm test:plugins` | a build, then the Vite, unplugin and Next plugins' tests |
| `pnpm test:examples` | a build, then the examples' tests |
| `pnpm test:matrix` | the edit matrix: every kind of edit of every module of the soundness fixture and the shared app, on both backends, each step compiled as a dev server and as webpack would and compared with a cold build. Four files, one at a time, hours each: `pnpm test:matrix:ci` runs them on GitHub instead. Not part of `pnpm test`, which runs its fixed cut (`editMatrixCut.test.ts`). It is for a change to `build.ts`, to the compiler's dependency code (`dependsOf`, `affected`, `changes`, what `hostFor` records) or to a plugin's watch code; `pnpm test:changed` names it then, and does not run it |
| `pnpm test:matrix:ci` | the edit matrix on GitHub's machines, for the commit you are on (`main` gets it each night, if the compiler, a bundler plugin or the lockfile changed since it passed: run it by hand before a release, or when a change cannot wait), as `pnpm test:ci` runs the checks: each of the four files in five parts (`TACTIQL_MATRIX_PART=2/5` runs the second one here). It takes over three hours of runners, so it stops when no change since the last commit it passed on is one `pnpm test:changed` names it for; `--anyway` runs it |
| `pnpm exec vitest run <file> -t '<name>'` | one file, or one test, from the repository root |
| `pnpm exec vitest run packages/library-oracle/` | the library oracle: the components of `packages/library-oracle/test/fixtures/oracle/src/probes/` hand a query's data to real tables, virtual lists, forms, stores, selects and charts, are compiled, and then run in jsdom on data that holds only what their documents select. `pnpm test:changed` runs it compiled on tsrs only; its typescript run is in `pnpm test` only |
| `TACTIQL_ORACLE_SEEDS=1-2000 pnpm exec vitest run packages/compiler/test/oracleGenerated.test.ts` | the oracle on generated programs: from each seed, a program hands a query's data through a copy and one to three components (a function, an FC, forwardRef, memo, a call signature, a const naming a memo) as a prop, a props spread or a call, to reads of two fields; it is compiled on both checkers, its document must have both reads or the compiler must refuse it, and it runs on data that records every read. Without the variable it runs seeds 1-400, as `pnpm test` does. Run seeds 1-2000 (about 85 s) after a change to `analyze.ts` or `link.ts`. A failure names its seed: `TACTIQL_ORACLE_SEEDS=<seed>` runs that program alone |
| `TACTIQL_RECHARTS_DIR=<dir> pnpm exec vitest run packages/compiler/test/rechartsTypes.test.ts` | a manual check, skipped without the variable: the copy of recharts' declarations in the soundness fixtures against the package. Install it outside the repository first: `dir=$(mktemp -d) && (cd "$dir" && npm init -y && npm install recharts@<version in the copy's header> react@19 react-dom@19 @types/react@19)`. Run it when the copy or the version changes |

To see each group as it finishes, run `TACTIQL_MATRIX_TRACE=1 pnpm test:matrix`.
If the run might be interrupted, use `TACTIQL_MATRIX_RESUME=1 pnpm test:matrix` from the start
and repeat the same command to continue. You can set both variables together. On a clean
local checkout this saves each group that passed before the first difference. A change to
the commit, fixture, Node or checker starts a fresh run. The whole-project edits always run
from the beginning. Omit `TACTIQL_MATRIX_RESUME` to run every group. CI always does so.

A test that runs a package as built (the CLI's `bin/tactiql.js`, a package's `dist`, an import of `@tactiql/<name>`, an example's app, a project with a vite or vitest config it runs) is not one `vitest related` finds from the package's sources: `pnpm test:changed` names it for a change to any module that build is made of, following its imports into the other packages, and also names a test that mentions a package in a way it cannot follow (`--unfollowed` lists those).

A change to how tests run (a vitest config, a package's `package.json` or tsconfig, the lockfile) concerns every test: `pnpm test:changed` names it, and `pnpm test:ci` is the run for it, as before a merge. The Next end-to-end test (`pnpm --filter tactiql-example-next test:e2e`) is not part of `pnpm test`: run it when `packages/next`, the runtime's server or hydration modules, the plugins or `examples/next` change. A `next build` or `next dev` of `examples/next` with a `NEXT_DIST_DIR` of its own reads a tsconfig of its own, `tsconfig.dist-<dir>.json`, which `next.config.ts` writes and git ignores: Next.js adds the build directory's types to the tsconfig it reads, and the tracked `tsconfig.json` stays as committed.

Vitest defaults to four workers or half the available cores, whichever is smaller. Set `TACTIQL_TEST_WORKERS` to a count or percentage. The runner caps it at half the cores, with a minimum of one worker. Use `TACTIQL_TEST_WORKERS=2` when sharing a machine. Each worker limits Go and Rayon to one thread of work so nested compilers and bundlers share the CPU.

Timeouts allow ten times a test's quiet run time, with a one-minute minimum. Scaling tests count checker requests or CPU time. On macOS, use `caffeinate -i -s pnpm test` to keep the machine awake.

## Lint and format

| Command | Runs |
| --- | --- |
| `pnpm lint` | [oxlint](https://oxc.rs/docs/guide/usage/linter) with the rules of `.oxlintrc.json`, a few seconds. Among them are rules against code that hides a failure or invents a type: an empty `catch`, a promise's error dropped without a reason, `as unknown as`, `any`, a mocked module |
| `pnpm lint:fix` | the same, and writes the fixes that are safe |
| `pnpm fmt` | [oxfmt](https://oxc.rs/docs/guide/usage/formatter), which writes the format of `.oxfmtrc.json` |
| `pnpm fmt:check` | the same, and names the files it would change |
| `pnpm knip` | [knip](https://knip.dev), which names the files, exports and dependencies nothing uses, a few seconds and no build. `knip.jsonc` says what is reached by something other than an import |

CI runs `pnpm lint`, `pnpm fmt:check` and `pnpm knip` on each pull request.

## Checking a release

[CI](.github/workflows/ci.yml) runs everything below for each pull request and each
push to `main`, and for a commit when you run `pnpm test:ci`. It answers within five
minutes: the suite and the Next.js tests are spread over thirteen runners by the
seconds each test took (`scripts/ci/plan.ts`), and a slow file is cut into parts. Each
test runs on one of them. A new test needs nothing. When one shard takes much
longer than the others, record the times of five green runs or more and commit them:
`node scripts/ci/timings.ts <run id>...`. One run is not enough: a runner can take twice
as long as another.
A runner of the Next.js tests takes two shards, the second in a copy of the repository
(`scripts/ci/next-pair.ts`), because one leaves more than half of the machine idle.

A push to `main` runs nothing again when `pnpm test:ci` or a pull request passed for the same commit in the
last 24 hours (`scripts/ci/passed.ts`). A commit rebased after its run is another commit and
runs in full. To test such a commit once more, run `pnpm test:ci --again` on it.

The Next.js tests run once for the files they read (`scripts/ci/next-inputs.ts`): a change to
the docs, to a package's tests or to another example skips them when they passed in the last
three days.

To run the checks on your machine, run them one at a time if you share a checkout.
The Next.js tests temporarily edit routes that the other tests read.

- Run `TACTIQL_REQUIRE_INSTALL=1 pnpm test` with access to the npm registry. This
  makes the packed install test fail if the registry is unreachable. It exercises
  an upgrade, a failed install, a clean install on TypeScript 5.9 and a server
  render after `npm ci --omit=dev`.
- Run `pnpm build` and `pnpm --filter tactiql-example-next test:e2e` to exercise
  production builds and development edits with both Turbopack and webpack.
- Run `pnpm test:release` to pack the packages and install the exact archives
  into two clean apps, one with npm and one with pnpm's isolated dependencies.
  It verifies checksums, loads the native ESM and React server entries and
  checks the dedicated adapters on TypeScript 5.9. Three smaller
  apps install the minimum supported peers for React, Preact and signals.
  The React and Preact apps render a boundary, and the Preact app checks the urql
  types with GraphQL 17 installed. This catches imports that only resolve when
  a different adapter or the compiler is installed.
  CI also checks code generation, runs the compiler and type checker on each
  example, and builds the apps and documentation.
  To run the browser checks locally, install the browsers once with
  `pnpm exec playwright-core install --only-shell chromium webkit`, then run
  `pnpm test:browser`. It builds the session and streaming examples, submits a
  form after an account switch and opens two live streams in separate cookie
  jars. Chromium and WebKit must show both visitors their own pages before
  the last part arrives. CI runs the checks against the apps it already built.

Keep the six public packages on one version. When changing the checker, update
the pinned `tsrs` dependency in the root and compiler together and test both
backends. Pack from a clean checkout. To pack without installing the test app,
run `pnpm pack:release`. This rebuilds every package from source and checks the
tarballs for matching dependencies, entry points, generated files and licenses.
If a previous build left files from deleted modules in a package’s `dist`,
move the files the command names out of that directory and run it again. It writes
the archives, `tactiql-build.json` and `SHA256SUMS` under `dist/release/<version>/`.
Run `shasum -a 256 -c SHA256SUMS` there to check a copy. The build record
identifies Node.js, pnpm and the source commit. A dirty checkout or a source
archive without Git metadata gets `commit: null`. Use a clean checkout for
a release. The command publishes nothing.

### Publishing

Releases are made with [Changesets](https://github.com/changesets/changesets) and staged on npm by
[a workflow](.github/workflows/release.yml), which npm trusts, so there is no npm token anywhere.

1. A change that someone installing a package can notice brings a changeset: `pnpm changeset`.
   [.changeset/README.md](.changeset/README.md) says what to write in it.
2. When changesets reach `main`, the workflow opens a pull request, "Version Packages". It sets the
   next version in all six packages, writes their changelogs and deletes the changesets. More
   changesets on `main` update it. Leave it open until you want a release.
3. Run `pnpm test:matrix:ci` on `main`. It answers at once when nothing the edit matrix is for
   changed since it passed: merges no longer wait for the matrix, so the release does.
4. Merge the pull request. The workflow runs `pnpm test:release`, stages the archives that passed on npm, and
   makes a tag and a GitHub release for each package.
5. A staged version cannot be installed yet. The run's summary lists an `npm stage approve <id>`
   for each package: run them in that order, with your second factor. The packages need each other
   at the same version, so installs fail until the last one is approved. `npm stage list` shows
   what is waiting.

A prerelease goes to the `next` tag on npm, any other version to `latest`. For release candidates,
run `pnpm changeset pre enter rc` and commit the file it writes; `pnpm changeset pre exit` ends that.

If a run stops halfway, run the workflow again: it skips what is published or already staged. To stage a
version again after `npm stage reject <id>`, delete its tag (`@tactiql/<name>@<version>`) and its
GitHub release first, because the tag is how the workflow knows it was staged.

### A package npm does not have

npm can only trust a workflow to release a package that exists, so the first version of a package
is published by hand, by a member of the `tactiql` organization who is logged in (`npm login`).

1. In a clean checkout of `main`, run `pnpm test:release`.
2. Run `pnpm publish:release`. It checks the archives against `SHA256SUMS` and the commit, and shows
   what npm would publish. Nothing is published yet.
3. Run `pnpm publish:release --publish`. If it stops halfway, run it again: it skips the packages
   that are already there.
4. Let the workflow stage later versions of each new package: `npm trust github <package> --file
   release.yml --repository JoviDeCroock/TactiQL --environment npm --allow-stage-publish`.

Until then the workflow only warns that packages are missing, and holds back the releases of the
others. It also needs the repository setting that lets GitHub Actions create pull requests.

After renaming the repository, change `repository` in each `package.json` and `repo` in
`.changeset/config.json`. npm keeps one trusted publisher for a package and compares the
repository's name: remove the old ones (`npm trust list <package>`, `npm trust revoke <package>
--id=<id>`) and trust the new name as in step 4.

npm attests where a package was built only when the repository is public. The workflow
asks for that attestation as soon as it is.

## Writing tests

Every test runs on every merge, so each one has to catch something no other test catches.

- A test must be able to fail for some change to the code it covers. Don't assert what the test set up (a mock's return value, a fixture echoed back, a constant), and don't compute the expected value with the code under test.
- Before adding a test, look for one that covers the same path. Grep for the scenario, or run `pnpm test:changed --list` on the module. Extend that test rather than writing a twin.
- Run a test on both checker backends only where the checker's answers change the result: analysis and incremental compiles, not printing, the CLI or bundler glue. Run it on both React and Preact only where the binding is what's tested. Say why in a comment at the `describe.each`.
- Compile once per file unless a test edits the project. Point written projects at the runtime stub (`runtimeStub` in `packages/compiler/test/projectRuntime.ts`), and run the CLI in process (`packages/cli/test/in-process.ts`) unless the process boundary is under test.
- Removing a redundant test is welcome: name what still covers it in the commit message. Never remove the only test that catches an untracked read, and never remove a soundness fixture.

## Compiler boundaries

[ARCHITECTURE.md](packages/compiler/ARCHITECTURE.md) says what each folder of the compiler holds.

When adding a data-flow rule, keep the syntax walk in [ModuleAnalysis](packages/compiler/src/analysis/module/module-analysis.ts),
in the file of its subject. Ask its `AnalysisHost` for facts about other files. [Compiler.hostFor](packages/compiler/src/compiler/analyses.ts)
records those dependencies so an edit invalidates the right modules. Keep the recursive
write calculation in [FieldWriteCycles](packages/compiler/src/analysis/field-writes.ts). It takes
summaries from each module and works without a checker. Only completed summaries belong
in the module cache. [SOUNDNESS.md](packages/compiler/SOUNDNESS.md) explains how to test
changes to call resolution and recursive analysis.

## Documentation

- [`README.md`](README.md): the pitch, a quick start and the map of the guide. Keep it short.
- [`docs/guide/`](docs/guide/): the full manual, one file per area. Its code samples are tests
  (see AGENTS.md).
- [`packages/cli/agents.md`](packages/cli/agents.md) and
  [`packages/cli/topics/`](packages/cli/topics/): the guide `tactiql agents` prints for coding agents
  in an app, shipped with the CLI.
- [`skills/`](skills/): the skills for agents building apps. `tactiql init --skills` writes them into an app, so the
  CLI's package carries a copy (`scripts/cli-skills.mjs`).
- [`docs/`](docs/): the Pracht documentation site. From the repository root, run `pnpm docs:dev`
  to read it locally or `pnpm docs:build` to export it to `docs/dist/client/`.
