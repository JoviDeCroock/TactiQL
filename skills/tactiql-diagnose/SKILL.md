---
name: tactiql-diagnose
description: Trace an unexpected or missing TactiQL field, explain a TACTIQL diagnostic, or find where a source read enters a compiled operation.
---

# Trace a field to its source

Run the CLI from the package with the TactiQL config and CLI dependency. Start with the failing screen, a printed operation, or an unexpected network request in the user's app.

1. For a build error, run `npx --no -- tactiql check <changed-file> --json`. Compilation errors give exit 1. A successful check can still carry warnings. Exit 2 means the invocation or configuration needs attention. Use the diagnostic's `related` locations and cause-specific `help`. For alternative causes run `npx --no -- tactiql explain <code>`. Review a diagnostic's `fix.edits` before applying a fix that could touch another file.
2. **From the document**, run `npx --no -- tactiql print <operation-name> --fields --json`. Inspect the field's contributors. A field may come from a fragment, a caller reading a hook's return, a cache key, or another query's reads of a mutation result. Find the contributing reader before removing a selection.
3. **From the source**, run `npx --no -- tactiql why <file>:<line> --brief --json` with the actual read's location. It gives each read's column and response path. Repeat with `file:line:column` without `--brief` for the argument, conditions and operation chain. For an untraced read, start at the lost hop, often a cast or a value kept in state.
4. After the edit, recheck the affected paths and print the owning operation again. A successful targeted print answers that operation only. Run unfiltered `npx --no -- tactiql check` for project-wide status.

If a development guard reports a missing field, compare the actual read with the printed document, including its response key and conditions. When they agree, rebuild the consuming app and verify its bundler transform is active. For an unexpected extra network request, attach `const log = requestLog(client)` from `@tactiql/runtime/testing` before mounting or acting. Inspect the reason on each entry. After the interaction settles, `log.filter(entry => entry.outcome === 'network')` counts operations answered by the network. Observe the transport itself for attempted sends.
