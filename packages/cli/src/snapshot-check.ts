import { namesakesIn, snapshotDiagnostic, snapshotState, type CheckResult, type Compiler, type Diagnostic } from '@tactiql/compiler';

/**
 * What a check of the whole project adds to the compiler's diagnostics for the operations
 * snapshot: TACTIQL1340 when the file is not what `tactiql codegen` would write now, with that
 * file as its fix (which `tactiql check --fix` applies, as it applies every fix), and TACTIQL1341
 * when the config asks for a snapshot that is not there (no fix: its message names the command).
 * Nothing while the check has errors, as codegen writes no snapshot then, or when the project
 * keeps none. `checked`: the result of `compiler.check()` of the whole project; `display`: how
 * the message names a file.
 */
export function snapshotCheck(
  compiler: Compiler,
  checked: Pick<CheckResult, 'diagnostics' | 'operations'>,
  display: (file: string) => string = (file) => file,
): Diagnostic[] {
  if (checked.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return [];
  const state = snapshotState(compiler, checked.operations);
  const stale = state && snapshotDiagnostic(compiler.config, state, display, namesakesIn(compiler));
  return stale ? [stale] : [];
}
