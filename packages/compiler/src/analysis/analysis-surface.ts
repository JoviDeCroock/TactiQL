/**
 * Layer 3 of the chain listed at the top of analyze.ts: what two or more of the sections above
 * it call in the rest of the analysis, declared once as abstract members. A call that only one
 * section makes is declared in that section. Each declaration says what its implementation
 * does; the class that holds the implementation is named where it is not `ModuleAnalysis`.
 */
import type { DataContext, Edit, Passed } from './analysis-results.ts';
import type { CallLike, FnNode, ParamPath, PropertyValues, Value, Write } from './analysis-types.ts';
import type { CalleeTarget } from './analyze.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { CheckerAccess } from './checker-access.ts';

export abstract class AnalysisSurface extends CheckerAccess {
  /** The context an expression names, when it carries schema data (see `dataContextOf`) (in `ContextData`). */
  abstract dataContext(node: Ast.Node): DataContext | undefined;
  /** A read of a signal's current value, `count.value` or `count.peek()`: the signal (`count`), or undefined (in `ReturnSummaries`). */
  abstract signalRead(expression: Ast.Node): Ast.Node | undefined;
  /** A name declared by `const` (or `using`), possibly inside a destructuring pattern (in `BindingWrites`). */
  protected abstract isConstName(name: Ast.Node): boolean;
  /** Whether a variable is declared at the top level of its module (in `Operations`). */
  protected abstract isModuleLevel(declaration: Ast.VariableDeclaration): boolean;
  /** The property a name spells: an identifier, a string, a number (`{ 0x1: x }` names "1"), or a computed key the checker types as one literal; undefined otherwise (in `ModuleSyntax`). */
  protected abstract nameOfProperty(name: Ast.Node | undefined): string | undefined;
  /** What a callee names, as every classification of calls sees it: the binding or property it reads, with its symbol; undefined for a callee that names nothing the compiler can tell (in `ReturnSummaries`). */
  protected abstract calleeTarget(callee: Ast.Node, keys?: 'literal' | 'typed', depth?: number): CalleeTarget | undefined;
  /** Whether a symbol's code is out of sight: declared in a package or a declaration file, and in the project only by types an interface adds (as `libraryDeclarations`) (in `WriteRuleAnalysis`). */
  protected abstract outOfSight(handles: Sync.Symbol['declarations']): boolean;
  /** The project function a call or JSX element runs: what a `const` wrapper wraps, the declaration of its signature, or what its callee names; undefined for a library's (in `FragmentSpreads`). */
  protected abstract calleeFunction(node: CallLike): FnNode | undefined;
  /** `X | null | undefined` as `X` when one type remains; unlike `getNonNullableType`, never `T & {}` (in `Callbacks`). */
  protected abstract withoutNullish(type: Sync.Type): Sync.Type;
  /** The functions a callee may be: as `callbacksIn` finds them, and through `bindingSource` for a name bound by a pattern or a loop (in `Callbacks`). */
  protected abstract functionsCalled(callee: Ast.Node): Passed;
  /** Whether a node is an assignment (`=`, `+=`, `??=`, ...) (in `BindingWrites`). */
  protected abstract isAssignment(node: Ast.Node): node is Ast.BinaryExpression;
  /** The parameter of the function around an expression that it is, as a path (`props.onSelect`, `onSelect` destructured from props, a `const` holding one); syntax only (in `Callbacks`). */
  protected abstract paramPathOf(expression: Ast.Node, depth?: number): ParamPath | undefined;
  /** What property `name` of an object may hold, as far as the object is written out in this module (in `FragmentSpreads`). */
  protected abstract propertyValues(expression: Ast.Node, name: string, depth?: number, binding?: Ast.Node): PropertyValues;
  /** Where the data in an expression comes from, kept by expression; a value that depends on itself is cut as a cycle (in `Resolution`). */
  protected abstract resolve(node: Ast.Node): Value;
  /** The expressions a function with a body returns, when every way out of it is a `return` of one (in `FragmentSpreads`). */
  protected abstract returnedExpressions(fn: FnNode | Ast.GetAccessorDeclaration | Ast.ConstructorDeclaration): Ast.Node[] | undefined;
  /** For what a call returns (`resolveCall`): every function a callee that does not name its function may be, with `unknown` where the compiler cannot follow it; undefined for a callee that names its function (in `Callbacks`). */
  protected abstract valueCallees(call: Ast.CallExpression): { fns: readonly FnNode[]; unknown?: Ast.Node } | undefined;
  /** How the binding a declaration name introduces is written after it is declared (in `BindingWrites`). */
  protected abstract writesOf(name: Ast.Node): readonly Write[];
  /** Name a function goes by: its own, or that of the variable/property it is assigned to (in `ModuleSyntax`). */
  protected abstract functionName(fn: FnNode): string | undefined;
  /** Which entry point of the generated module a call calls (`startQuery`, `refetch`, ...), if any (in `Operations`). */
  protected abstract generatedEntry(call: Ast.CallExpression): string | undefined;
  /** Whether `name` (the `value` of `count.value`, the `peek` of `count.peek()`) is a member of a `@preact/signals` signal, recognised by the symbol it resolves to (in `ReturnSummaries`). */
  protected abstract isSignalMember(name: Ast.Node): boolean;
  /** The parameter of `fn` (and the names below it) an expression reads: as `paramPathOf`, and also for a constructor, whose parameters `paramPathOf` does not know (`constructor(callback) { callback(); }`) (in `Callbacks`). */
  protected abstract ownParamPath(expression: Ast.Node, fn: FnNode): { index: number; path: readonly string[] } | undefined;
  /** Whether a function value may be one of the project's: its type has a signature declared in the project, or says nothing (in `Callbacks`). */
  protected abstract mayBeProjectFunction(expression: Ast.Node): boolean;
  /** The name a plain name or member reads (`continent`, `props.continent`, `shown.value`) (in `ArgumentSites`). */
  protected abstract nameOfValue(expression: Ast.Node): string | undefined;
  /** Applies the rewrites that fall inside a range to the source text of that range (in `Operations`). */
  protected abstract textWithEdits(start: number, end: number, edits: readonly Edit[]): string;
  /** Follows a function value to its implementation, through wrappers declared outside the project (`memo(fn)`) (in `FragmentSpreads`). */
  protected abstract functionFromExpression(expression: Ast.Node, depth?: number): FnNode | undefined;
  /** Expressions a function can return (in `Resolution`). */
  protected abstract returnsOf(fn: FnNode): Ast.Node[];
  /** An expression's text on one line, cut at 60 characters (in `Provenance`). */
  protected abstract shortText(node: Ast.Node): string;
  /** Where a value that may be one of several expressions comes from: untraceable when one of them carries schema data that cannot be traced (in `Resolution`). */
  protected abstract union(nodes: readonly (Ast.Node | undefined)[], chosen?: boolean): Value;
  /** The line a node starts on, counted from 1 (in `Resolution`). */
  protected abstract lineOf(node: Ast.Node): number;
  /** A name compiled code introduces (`$tactiqlVerify`, an artifact, a page parameter), unique in this module */
  abstract binding(base: string): string;
  /** `Object`, `Array`, `Promise`, `undefined`: the global of that name, not a binding of the project's (a parameter named `undefined`, a local `JSON`) or an import of a package's (`import { Promise } from 'bluebird'`) (in `FragmentSpreads`). */
  protected abstract isGlobalObject(node: Ast.Node, name: string): boolean;
}
