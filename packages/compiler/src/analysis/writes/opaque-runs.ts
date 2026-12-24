/**
 * What a function of the project runs out of sight, followed through its own calls and base classes.
 */
import type { OpaqueRun } from '../analysis-results.ts';
import type { FnNode, WindowCall } from '../analysis-types.ts';
import { OPAQUE_DEPTH } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { StaleWrites } from './stale-writes.ts';

export abstract class OpaqueRuns extends StaleWrites {
  /** Whether running a function may call code out of sight, and those being answered (see `runsOpaque`). */
  private opaqueRuns = new Map<string, { opaque: boolean; handed: ReadonlySet<number> }>();
  private opaqueComputing = new Set<string>();

  /**
   * Whether a call of project functions (`bodies`, with `args`; undefined: not known)
   * may run code the compiler cannot see: in what they run (see `runsOpaque`), or a
   * callback they call right away (`FieldWrites.callsNow`) that the call hands them and
   * that is out of sight. A callback held in a parameter of `owner` is for the callers
   * of `owner` to check: `owner` calls it right away too.
   */
  protected followedOpaque(
    bodies: readonly FnNode[], args: readonly Ast.Node[] | undefined, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
    roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
  ): boolean {
    const k = this.kind;
    const runs = (fn: FnNode) => {
      const answer = this.host.opaqueFor(fn, depth + 1);
      for (const key of answer.pending ?? []) pending?.add(key);
      return answer.opaque;
    };
    for (const body of bodies) {
      if (runs(body)) return true;
      // What it hands a library of its parameters: what this call passes there (see `handsOn`).
      for (const index of this.host.opaqueFor(body, depth + 1).handed ?? []) {
        if (!args || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) return true;
        const arg = args[index];
        if (arg && this.handsOn(arg, roots, owner, handed)) return true;
      }
      for (const { index, path } of this.host.fieldWritesFor(body).callsNow) {
        if (!args || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) return true;
        let value: Ast.Node | undefined = args[index];
        for (const step of path) {
          const literal: Ast.Node | undefined = value && this.skipOuter(value);
          if (literal?.kind !== k.ObjectLiteralExpression) return true;
          const properties = (literal as Ast.ObjectLiteralExpression).properties;
          if (properties.some((property) => property.kind === k.SpreadAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) === undefined)) return true;
          const property = properties.findLast((candidate) => this.nameOfProperty((candidate as Ast.PropertyAssignment).name) === step);
          value = !property ? undefined
            : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : property.kind === k.MethodDeclaration ? property : undefined;
          if (!value) break;
        }
        if (!value) continue;
        const node = this.skipOuter(value);
        // Written there, it runs where it is passed: its calls are the caller's own (see `windowCallsIn`).
        if (this.isFunctionLiteral(node) || node.kind === k.MethodDeclaration) continue;
        if (owner && !path.length) {
          const param = this.paramPathOf(node);
          if (param && same(param.fn, owner)) continue;
        }
        const fns = this.functionsOf(node);
        // A function out of sight, or one that calls what it is given, with what this call cannot tell.
        if (!fns.length || fns.some((fn) => runs(fn) || this.host.fieldWritesFor(fn).callsNow.length > 0)) return true;
      }
    }
    return false;
  }

  /** The project classes `super(...)` in a constructor runs: the base class and those it extends. */
  protected baseClassesOf(call: WindowCall): Ast.ClassLikeDeclaration[] {
    const k = this.kind;
    let node: Ast.Node | undefined = call.parent;
    while (node && node.kind !== k.ClassDeclaration && node.kind !== k.ClassExpression) node = node.parent;
    const heritage = (node as Ast.ClassLikeDeclaration | undefined)?.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword);
    const base = (heritage?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
    return base ? this.classesOf(base) : [];
  }

  /**
   * Whether making an instance of project classes (a class and those it extends) may run
   * code the compiler cannot see: in a field initializer of any, or in the first
   * constructor written, which gets the arguments.
   */
  protected constructedOpaque(
    classes: readonly Ast.ClassLikeDeclaration[], args: readonly Ast.Node[], owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
    roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
  ): boolean {
    const k = this.kind;
    // A class declared only (`declare class`), or one that extends a library class: its constructor is out of sight.
    const ambient = (made: Ast.ClassLikeDeclaration) => made.getSourceFile().isDeclarationFile || !!made.modifiers?.some((modifier) => modifier.kind === k.DeclareKeyword);
    if (classes.some(ambient)) return true;
    const base = (classes.at(-1)!.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword)?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
    if (base) {
      if (!this.libraryDeclarations(this.calleeTarget(base)?.symbol?.declarations ?? [])) return true;
    }
    for (const made of classes) {
      const answer = this.host.opaqueFor(made as unknown as FnNode, depth + 1);
      for (const key of answer.pending ?? []) pending?.add(key);
      if (answer.opaque) return true;
    }
    const constructor = classes.flatMap((made) => made.members.filter((member) => member.kind === k.Constructor && (member as Ast.ConstructorDeclaration).body))[0];
    return !!constructor && this.followedOpaque([constructor as unknown as FnNode], args, owner, depth, pending, roots, handed);
  }

  /**
   * Whether running a function of this module may call code the compiler cannot see
   * into (see `callLeaves`), in its body, in callbacks it runs right away, or in what
   * they call, followed as deep as `OPAQUE_DEPTH`. A callback it is handed and calls
   * right away is for each of its callers to check (see `followedOpaque`). For a class,
   * its field initializers.
   */
  runsOpaque(fn: FnNode, depth: number): OpaqueRun {
    const k = this.kind;
    const key = keyOf(fn);
    const known = this.opaqueRuns.get(key);
    if (known !== undefined) return known;
    if (depth > OPAQUE_DEPTH) return { opaque: true, pending: new Set(['depth']) };
    // Recursion: what it calls is being answered further up; until then, it may hand any parameter on.
    const parameters = (fn as Ast.Node).kind === k.ClassDeclaration || (fn as Ast.Node).kind === k.ClassExpression ? [] : fn.parameters ?? [];
    if (this.opaqueComputing.has(key)) return { opaque: false, pending: new Set([key]), handed: new Set(parameters.map((_, index) => index)) };
    this.opaqueComputing.add(key);
    const pending = new Set<string>();
    const handed = new Set<number>();
    try {
      let opaque = false;
      const node = fn as Ast.Node;
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
        for (const member of (node as Ast.ClassLikeDeclaration).members) {
          if (member.kind !== k.PropertyDeclaration || !(member as Ast.PropertyDeclaration).initializer) continue;
          if ((member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword)) continue;
          opaque = this.windowCallsIn(member).some(({ call }) => this.callLeaves(call, 'any', undefined, depth, pending) !== 'leaves');
          if (opaque) break;
        }
      } else {
        const callsNow = this.fieldWrites(fn).callsNow;
        opaque = this.windowCallsIn(fn).some(({ call }) => {
          if (call.kind === k.CallExpression) {
            // A callback of its own it calls right away: its callers check what they hand it.
            const callee = this.skipOuter((call as Ast.CallExpression).expression);
            const own = this.ownParamPath(callee, fn);
            if (own && callsNow.some((entry) => entry.index === own.index && entry.path.join('\0') === own.path.join('\0'))) return false;
          }
          return this.callLeaves(call, 'any', fn, depth, pending, handed) !== 'leaves';
        });
      }
      pending.delete(key);
      const answer = { opaque, handed };
      if (!pending.size) this.opaqueRuns.set(key, answer);
      return { ...answer, ...(pending.size ? { pending } : {}) };
    } finally {
      this.opaqueComputing.delete(key);
    }
  }
}
