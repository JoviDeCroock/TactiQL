/** What a build session keeps of the modules it handed out, and of the work it does between changes. */
import { createHash } from 'node:crypto';
import type { Compiler } from '../compiler/compiler.ts';
import type { ModuleDependencies, OutputReads, TransformResult } from '../compiler/compiler-types.ts';
import type { Diagnostic } from '../diagnostics/diagnostics.ts';
import type { Steps } from '../shared/steps.ts';

/**
 * `warnings` and `errors` as each compile has them; `notes` only those this compile of the
 * module introduces: a dev server prints a note once, on the save that brings it, not again
 * on every rebuild while it stays (`tactiql check` lists them all).
 *
 * `watchesEveryFile`: a file the module's `dependencies` do not name can change its output. A
 * module that starts importing or calling one whose importers it searched (`depends.importersOf`:
 * the keys its callers pass, the readers of a context), that starts writing a member it looked up
 * by name (`depends.names`), a file of the base name of a module whose name its code holds
 * created or deleted (`namesInCode`), or any module (`depends.anything`). A tool that compiles a module
 * again only when one of its dependencies changes (webpack, Rspack, Next) compiles this one at
 * every change, as it does a module with operations.
 */
export type SessionResult = TransformResult & { errors: Diagnostic[]; warnings: Diagnostic[]; notes: Diagnostic[]; watchesEveryFile?: true };
/** A result, with what it was made from (`Compiler.outputReads`). */
export type CompiledResult = SessionResult & { readonly reads: OutputReads | undefined };
export type Change = { file: string; event: 'create' | 'update' | 'delete' };
/**
 * A write of the snapshot `scheduleSnapshot` asked for: its delay and `written`, and once the delay passed its steps,
 * with what they began on (the compiler, what it derived, the changes the session had heard of).
 */
export interface PendingSnapshot {
  delay: number;
  written: ((wrote: boolean) => void) | undefined;
  run?: { steps: Steps<boolean>; compiler: Compiler; generation: number; changes: number };
}
/** The modules a change left behind whose output it changed, each with who has it already (`transform`'s `by`). */
export type BehindModules = ReadonlyMap<string, ReadonlySet<string>>;

/** What a module was last compiled to, as the build tool got it. */
export interface Handed {
  /** The text it was compiled from. */
  code: string;
  /** A digest of the output and its diagnostics (see `digestOf`). */
  output: string;
  /** What that output depends on (see `Compiler.dependencyOf`). */
  depends: ModuleDependencies;
  /** What it was made from (see `Compiler.outputReads`): undefined for every file. */
  reads: OutputReads | undefined;
  /** Whether the build tool was told a file that `dependencies` do not name can change it (`watchesEveryFile`). */
  watches: boolean;
  /** Whether that output may name a place in a file: it has a diagnostic, or `file.tsx:12` in its code. */
  places: boolean;
}

/**
 * What a build tool shows and keeps of a module's result: its code, and each diagnostic whole
 * (a warning is shown where the module is transformed). A diagnostic's related locations name
 * lines of other files, and its fix edits them: an edit there that moves them changes what the
 * tool shows though the module's code stays the same. Whether it watches the project is the tool's
 * to act on (`watchesProject`). Whether it watches every file is too, once: a tool told so stays right
 * when that ends, and what a module was seen to depend on varies with what was compiled before it
 * (`Handed.watches`).
 */
export function digestOf(result: SessionResult | undefined): string {
  if (!result) return '';
  const hash = createHash('sha256').update(result.code ?? '\0');
  for (const diagnostic of result.diagnostics) hash.update(`\0${JSON.stringify(diagnostic)}`);
  if (result.watchesProject) hash.update('\0watches the project');
  return hash.digest('hex');
}

/** Whether the build tool needs a module again: another output, or one that every file may change now, which it was not told. */
export function differs(result: SessionResult | undefined, last: Handed): boolean {
  return digestOf(result) !== last.output || (!!result?.watchesEveryFile && !last.watches);
}
