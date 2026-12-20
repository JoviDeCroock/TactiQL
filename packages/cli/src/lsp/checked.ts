/**
 * What the language server's check of the whole project publishes: what `tactiql check` reports,
 * the compiler's diagnostics, the notes of what is checked, and the operations snapshot's
 * (`snapshotCheck`: TACTIQL1340 when it is not what codegen would write, with the fix that writes
 * it; TACTIQL1341 when the config asks for one that is not there), once the project compiles.
 */
import { relative } from 'node:path';
import type { CheckOptions, CheckResult, Compiler } from '@tactiql/compiler';
import { snapshotCheck } from '../snapshot-check.ts';

export function checkedProject(compiler: Compiler, options: CheckOptions = {}): CheckResult {
  const checked = compiler.check(undefined, options);
  const result = { ...checked, diagnostics: [...checked.diagnostics, ...compiler.checkedNotes(checked, undefined, options)] };
  const display = (file: string) => relative(compiler.config.root, file) || file;
  return { ...result, diagnostics: [...result.diagnostics, ...snapshotCheck(compiler, result, display)] };
}
