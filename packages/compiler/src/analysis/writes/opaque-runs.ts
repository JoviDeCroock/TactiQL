/**
 * What a function of the project runs out of sight, followed through its own calls and base classes.
 */
import type { OpaqueRun } from '../analysis-results.ts';
import type { FnNode, WindowCall } from '../analysis-types.ts';
import { OPAQUE_DEPTH } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { handsOn } from './hidden-holders.ts';
import { isFunctionLiteral, skipOuter } from '../syntax-helpers.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { ownParamPath, paramPathOf } from '../callbacks/parameter-paths.ts';
import { functionsOf } from '../fragment-arguments.ts';
import { classesOf, fieldWrites } from '../places/called-classes.ts';
import { callLeaves, libraryDeclarations, windowCallsIn } from './opaque-calls.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';

/**
 * Whether a call of project functions (`bodies`, with `args`; undefined: not known)
 * may run code the compiler cannot see: in what they run (see `runsOpaque`), or a
 * callback they call right away (`FieldWrites.callsNow`) that the call hands them and
 * that is out of sight. A callback held in a parameter of `owner` is for the callers
 * of `owner` to check: `owner` calls it right away too.
 */
export function followedOpaque(mod: ModuleAnalysis, 
  bodies: readonly FnNode[], args: readonly Ast.Node[] | undefined, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
  roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
): boolean {
  const k = mod.kind;
  const runs = (fn: FnNode) => {
    const answer = mod.host.opaqueFor(fn, depth + 1);
    for (const key of answer.pending ?? []) pending?.add(key);
    return answer.opaque;
  };
  for (const body of bodies) {
    if (runs(body)) return true;
    // What it hands a library of its parameters: what this call passes there (see `handsOn`).
    for (const index of mod.host.opaqueFor(body, depth + 1).handed ?? []) {
      if (!args || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) return true;
      const arg = args[index];
      if (arg && handsOn(mod, arg, roots, owner, handed)) return true;
    }
    for (const { index, path } of mod.host.fieldWritesFor(body).callsNow) {
      if (!args || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) return true;
      let value: Ast.Node | undefined = args[index];
      for (const step of path) {
        const literal: Ast.Node | undefined = value && skipOuter(mod, value);
        if (literal?.kind !== k.ObjectLiteralExpression) return true;
        const properties = (literal as Ast.ObjectLiteralExpression).properties;
        if (properties.some((property) => property.kind === k.SpreadAssignment || nameOfProperty(mod, (property as Ast.PropertyAssignment).name) === undefined)) return true;
        const property = properties.findLast((candidate) => nameOfProperty(mod, (candidate as Ast.PropertyAssignment).name) === step);
        value = !property ? undefined
          : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.MethodDeclaration ? property : undefined;
        if (!value) break;
      }
      if (!value) continue;
      const node = skipOuter(mod, value);
      // Written there, it runs where it is passed: its calls are the caller's own (see `windowCallsIn`).
      if (isFunctionLiteral(mod, node) || node.kind === k.MethodDeclaration) continue;
      if (owner && !path.length) {
        const param = paramPathOf(mod, node);
        if (param && same(param.fn, owner)) continue;
      }
      const fns = functionsOf(mod, node);
      // A function out of sight, or one that calls what it is given, with what this call cannot tell.
      if (!fns.length || fns.some((fn) => runs(fn) || mod.host.fieldWritesFor(fn).callsNow.length > 0)) return true;
    }
  }
  return false;
}

/** The project classes `super(...)` in a constructor runs: the base class and those it extends. */
export function baseClassesOf(mod: ModuleAnalysis, call: WindowCall): Ast.ClassLikeDeclaration[] {
  const k = mod.kind;
  let node: Ast.Node | undefined = call.parent;
  while (node && node.kind !== k.ClassDeclaration && node.kind !== k.ClassExpression) node = node.parent;
  const heritage = (node as Ast.ClassLikeDeclaration | undefined)?.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword);
  const base = (heritage?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
  return base ? classesOf(mod, base) : [];
}

/**
 * Whether making an instance of project classes (a class and those it extends) may run
 * code the compiler cannot see: in a field initializer of any, or in the first
 * constructor written, which gets the arguments.
 */
export function constructedOpaque(mod: ModuleAnalysis, 
  classes: readonly Ast.ClassLikeDeclaration[], args: readonly Ast.Node[], owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
  roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
): boolean {
  const k = mod.kind;
  // A class declared only (`declare class`), or one that extends a library class: its constructor is out of sight.
  const ambient = (made: Ast.ClassLikeDeclaration) => made.getSourceFile().isDeclarationFile || !!made.modifiers?.some((modifier) => modifier.kind === k.DeclareKeyword);
  if (classes.some(ambient)) return true;
  const base = (classes.at(-1)!.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword)?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
  if (base) {
    if (!libraryDeclarations(mod, calleeTarget(mod, base)?.symbol?.declarations ?? [])) return true;
  }
  for (const made of classes) {
    const answer = mod.host.opaqueFor(made as unknown as FnNode, depth + 1);
    for (const key of answer.pending ?? []) pending?.add(key);
    if (answer.opaque) return true;
  }
  const constructor = classes.flatMap((made) => made.members.filter((member) => member.kind === k.Constructor && (member as Ast.ConstructorDeclaration).body))[0];
  return !!constructor && followedOpaque(mod, [constructor as unknown as FnNode], args, owner, depth, pending, roots, handed);
}

/**
 * Whether running a function of this module may call code the compiler cannot see
 * into (see `callLeaves`), in its body, in callbacks it runs right away, or in what
 * they call, followed as deep as `OPAQUE_DEPTH`. A callback it is handed and calls
 * right away is for each of its callers to check (see `followedOpaque`). For a class,
 * its field initializers.
 */
export function runsOpaque(mod: ModuleAnalysis, fn: FnNode, depth: number): OpaqueRun {
  const k = mod.kind;
  const key = keyOf(fn);
  const known = mod.opaqueRuns.get(key);
  if (known !== undefined) return known;
  if (depth > OPAQUE_DEPTH) return { opaque: true, pending: new Set(['depth']) };
  // Recursion: what it calls is being answered further up; until then, it may hand any parameter on.
  const parameters = (fn as Ast.Node).kind === k.ClassDeclaration || (fn as Ast.Node).kind === k.ClassExpression ? [] : fn.parameters ?? [];
  if (mod.opaqueComputing.has(key)) return { opaque: false, pending: new Set([key]), handed: new Set(parameters.map((_, index) => index)) };
  mod.opaqueComputing.add(key);
  const pending = new Set<string>();
  const handed = new Set<number>();
  try {
    let opaque = false;
    const node = fn as Ast.Node;
    if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
      for (const member of (node as Ast.ClassLikeDeclaration).members) {
        if (member.kind !== k.PropertyDeclaration || !(member as Ast.PropertyDeclaration).initializer) continue;
        if ((member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword)) continue;
        opaque = windowCallsIn(mod, member).some(({ call }) => callLeaves(mod, call, 'any', undefined, depth, pending) !== 'leaves');
        if (opaque) break;
      }
    } else {
      const callsNow = fieldWrites(mod, fn).callsNow;
      opaque = windowCallsIn(mod, fn).some(({ call }) => {
        if (call.kind === k.CallExpression) {
          // A callback of its own it calls right away: its callers check what they hand it.
          const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
          const own = ownParamPath(mod, callee, fn);
          if (own && callsNow.some((entry) => entry.index === own.index && entry.path.join('\0') === own.path.join('\0'))) return false;
        }
        return callLeaves(mod, call, 'any', fn, depth, pending, handed) !== 'leaves';
      });
    }
    pending.delete(key);
    const answer = { opaque, handed };
    if (!pending.size) mod.opaqueRuns.set(key, answer);
    return { ...answer, ...(pending.size ? { pending } : {}) };
  } finally {
    mod.opaqueComputing.delete(key);
  }
}

