# Checking a large app

Use the [Saleor Dashboard](https://github.com/saleor/saleor-dashboard/tree/70ce24d1388c092ab98191d0ae76c95861963bf9)
benchmark to check a partial migration against a real schema and source tree. Run these
commands from the TactiQL root after installing dependencies. The checkout can live anywhere.

```sh
pnpm build
git clone --filter=blob:none --no-checkout https://github.com/saleor/saleor-dashboard.git ../saleor-dashboard
git -C ../saleor-dashboard checkout --detach 70ce24d1388c092ab98191d0ae76c95861963bf9
node packages/compiler/bench/saleor.ts ../saleor-dashboard
```

The benchmark copies the dashboard's TypeScript sources and main schema into a temporary
directory. It adds [nine queries](Dashboard.ts) and their
[shared functions](Rows.ts). It uses the dashboard's own
channel and shipping helpers. The initial TactiQL check covers the whole source tree, including
Apollo code, generated files and tests: it analyses what the ported modules can hand data to, and reads the text of the rest. `--scoped` limits that check to the migration.
Use `--backend tsrs` to run the same checks with tsrs.

The benchmark validates the original and generated operations against the schema and
compares their field paths and arguments after expanding fragments. It ignores aliases,
`__typename`, duplicate selections and selection order. Each port binds variables directly
to parameters of the same name. The schema can permit a nullable variable where the
original query required one. Only the two added modules and the generated TactiQL module
are type-checked. This uses a standalone tsconfig without installing the dashboard's
dependencies or running its UI.

The migration must compile without diagnostics other than TACTIQL1372: the original queries send a
deprecated argument, and so do the ports. A diagnostic elsewhere in the dashboard is reported under
`existingDiagnostics`, after the benchmark removed the contents of both ported modules and found it
again. A different diagnostic fails the run.

The report separates compiler creation from the first check. The edit adds `category.slug`
to a shared row and must update both category queries. The undo must restore the original
persisted manifest. Both measure `update` and a check of the two ported modules. Compare
checker request counts first. Wall time includes other work on the machine, and Node CPU
time excludes the checker process. For controlled changes in project size, use `pnpm bench`.

On the pinned checkout with TypeScript 7.1.1-rc and with tsrs, the first check of 4,905 modules makes
57,659 checker requests: it analyses the 114 modules schema data can be in (`Compiler.schemaModules`),
the ported ones and what the dashboard's helpers import among them. Analysing every module took 489,510
and reported eight TACTIQL1055 errors in code that never uses TactiQL. Starting with `--scoped` takes 738.
The edit and undo each take 675 in both runs. The nine queries match 38 field paths.
