/**
 * What the language server's check of the whole project publishes: what `tactiql check` reports,
 * the compiler's diagnostics, the notes of what is checked, and the operations snapshot's
 * (TACTIQL1340 when it is not what codegen would write, with the fix that writes it; TACTIQL1341
 * when the config asks for one that is not there), once the project compiles.
 *
 * The snapshot's part repeats what the check command in ../index.ts does today, with the
 * compiler's functions it calls. It is replaced by the exported snapshot check (it takes a check's
 * result and returns its diagnostics) that the CLI's own fix of `check --fix` adds, once that is
 * on main.
 */
import { relative } from 'node:path';
import { namesakesIn, snapshotDiagnostic, snapshotState, type CheckResult, type Compiler } from '@tactiql/compiler';

export function checkedProject(compiler: Compiler): CheckResult {
  const checked = compiler.check();
  const diagnostics = [...checked.diagnostics, ...compiler.checkedNotes(checked)];
  if (!diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
    const state = snapshotState(compiler, checked.operations);
    const display = (file: string) => relative(compiler.config.root, file) || file;
    const stale = state && snapshotDiagnostic(compiler.config, state, display, namesakesIn(compiler));
    if (stale) diagnostics.push(stale);
  }
  return { ...checked, diagnostics };
}
