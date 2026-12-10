# Working in this repository

- Tests: `pnpm test:changed` while working (the tests a change can break, see the README's
  [Running the tests](README.md#running-the-tests)), `pnpm test` before a merge. One file:
  `pnpm exec vitest run <file>` from the repository root.
- Other runs share the machine: a run takes half the cores by default. Set
  `NOGQL_TEST_WORKERS` lower (`2`) when several agents run full suites at once, never higher
  than the default unless the machine is yours alone. Wrap a long run in `caffeinate -i -s`
  on macOS: a sleep fails tests.
- A red test means the code is wrong: limits are ten times a test's quiet time
  (`vitest.shared.ts`), and timing tests count round trips or CPU time. A test that fails only
  under load is a bug of the test: make it count instead of raising its limit.
- A test's limit: `compileLimit(seconds alone on a quiet machine)` from `vitest.shared.ts`,
  not a number of its own.
- New soundness fixtures go in `packages/compiler/test/fixtures/soundness/src/soundness/`,
  not in the shared app (`fixtures/app`), which every CLI and whole-project test compiles.
