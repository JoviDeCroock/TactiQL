/**
 * Layer 3 of the chain listed at the top of analyze.ts: what two or more of the sections above
 * it call in the rest of the analysis, declared once as abstract members. A call that only one
 * section makes is declared in that section. Each declaration says what its implementation
 * does; the class that holds the implementation is named where it is not `ModuleAnalysis`.
 */
import type { DataContext } from './analysis-results.ts';
import type { CallLike, FnNode } from './analysis-types.ts';
import type { CalleeTarget } from './analyze.ts';
import type { Ast, Sync } from './backend.ts';
import { CheckerAccess } from './checker-access.ts';

export abstract class AnalysisSurface extends CheckerAccess {
  /** The context an expression names, when it carries schema data (see `dataContextOf`). */
  abstract dataContext(node: Ast.Node): DataContext | undefined;
  /** A read of a signal's current value, `count.value` or `count.peek()`: the signal (`count`), or undefined. */
  abstract signalRead(expression: Ast.Node): Ast.Node | undefined;
  /** A name declared by `const` (or `using`), possibly inside a destructuring pattern. */
  protected abstract isConstName(name: Ast.Node): boolean;
  /** Whether a variable is declared at the top level of its module. */
  protected abstract isModuleLevel(declaration: Ast.VariableDeclaration): boolean;
  /** The property a name spells: an identifier, a string, a number (`{ 0x1: x }` names "1"), or a computed key the checker types as one literal; undefined otherwise. */
  protected abstract nameOfProperty(name: Ast.Node | undefined): string | undefined;
  /** What a callee names, as every classification of calls sees it: the binding or property it reads, with its symbol; undefined for a callee that names nothing the compiler can tell. */
  protected abstract calleeTarget(callee: Ast.Node, keys?: 'literal' | 'typed', depth?: number): CalleeTarget | undefined;
  /** Whether a symbol's code is out of sight: declared in a package or a declaration file, and in the project only by types an interface adds (as `libraryDeclarations`). */
  protected abstract outOfSight(handles: Sync.Symbol['declarations']): boolean;
  /** The project function a call or JSX element runs: what a `const` wrapper wraps, the declaration of its signature, or what its callee names; undefined for a library's. */
  protected abstract calleeFunction(node: CallLike): FnNode | undefined;
  /** `X | null | undefined` as `X` when one type remains; unlike `getNonNullableType`, never `T & {}`. */
  protected abstract withoutNullish(type: Sync.Type): Sync.Type;
}
