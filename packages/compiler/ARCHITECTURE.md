# How the compiler is laid out

A check or a build goes through the folders of `src/` in this order.

| Folder | What it does |
| --- | --- |
| `project/` | Finds the project: its config, its files, who imports whom, which modules run on a server. |
| `schema/` | Reads the schema and generates the module an app imports its API from. |
| `checker/` | Talks to the TypeScript 7 process (`typescript` or `tsrs`), and records what each answer rested on. |
| `analysis/` | Follows what each component and function of a module reads, and writes operations and fragments from it. |
| `link/` | Joins fragments into the document each operation is sent as, and works out what a mutation refetches. |
| `compiler/` | `Compiler`: the modules of a project over time, what an edit reaches, and the compiled text of a module. |
| `diagnostics/` | Every code with its explanation and the recipes that fix it. |
| `reports/` | What the CLI prints from a finished check: the snapshot, `why`, `scope`, fixtures. |
| `editor/` | What the language server asks. |
| `shared/` | Small helpers with no knowledge of the rest. |

`build.ts` is the session the bundler plugins compile through, with its parts in `build/`, `ir.ts` the operations and
fragments as data (what `analysis/` gives `link/`), and `index.ts` what the package exports.

## The analysis

`ModuleAnalysis` (`module/module-analysis.ts`) holds what is known of one module: its syntax, the
checker, and what has been worked out so far. The analysis is functions that take it as `mod`, a
file per subject, and `run` in `module/drive.ts` calls them in turn. They call each other freely:
where a value comes from depends on calls, and what a call returns depends on values. So files
import each other in circles, which is safe as long as a file only declares functions: nothing of
another file of the analysis is used while the files load.

Code outside `src/analysis/`, and one module's analysis asking another's, calls the methods of
`ModuleAnalysis`. Each runs its function under that module's frame, which records the files it
reads (`analysis-frames.ts`).

The folders of `src/analysis/`:

| Folder | Subject |
| --- | --- |
| (files beside the folders) | Syntax, questions to the checker, ambient values, a fragment's arguments, live queries held as signals. |
| `places/` | Which object an expression reaches, and what may write it. |
| `writes/` | The write rule: a value computed at the start of a query must be the one the read sees. |
| `hoisting/` | Which arguments and conditions can be computed at the start. |
| `operations/` | The calls that start queries, pages and mutations. Selections, arguments and `why` follow, beside the folders. |
| `owners/` | Which functions own a fragment. |
| `positions/` | Every place a value is handed on with a type of its own. |
| `contexts/` | Data passed through a context. |
| `resolution/` | Where the data in an expression comes from (`resolve`). |
| `bindings/` | Variables, state, reducers and lists filled later. |
| `returns/` | What a function of the project returns. |
| `packages/` | Data handed to a library: rows, forms, keys, getters. |
| `callbacks/` | Functions handed to code that calls them with data. |
| `spreads/` | Which fragments a call or an element spreads. |
| `module/` | `ModuleAnalysis`, what runs the analysis (`drive.ts`), and the compiled text's edits. |

`Compiler` (`compiler/`) and `OperationLink` (`link/operation/`) are each one class written as a
chain: a file holds one subject as a class that extends the one before it, over the state in
`compiler-state.ts` and `link-state.ts`. It calls what is below it directly, and declares what it
calls further up as `protected abstract`.

## What holds it together

- [SOUNDNESS.md](SOUNDNESS.md) lists every place that takes a function from the checker or reads
  another file, and tests hold its tables to the code.
- `test/structure.test.ts` limits how long a file and a function may be. The ones that were longer
  when it was written are listed there, and may only get shorter.
- A module's analysis may read another file only through its `AnalysisHost` (`hostFor` in
  `compiler/analyses.ts`), which records it, so that an edit there analyses the module again.
