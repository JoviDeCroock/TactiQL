/**
 * Summaries of the project's generic functions, asked of their module, and the relations between what a body is given
 * and what it returns.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { ERRORS_OF, IS_REFRESHING, IS_STALE, REFETCH } from '../../schema/codegen.ts';
import { CALL_DEPTH, checkBody, type Called, type EffectKey, type Effects, type LooseRelations, type Relations, type Unresolved } from '../generic-effects.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { Sinks } from './sinks.ts';

export abstract class GenericSummaries extends Sinks {
  /** `genericEffects` by function, parameter and whether the data is its items; null while it is being walked. */
  private genericSummaries = new Map<string, Effects | null>();

  /** The names a step of a generic function's read can be at this call: its literals, or what the call passes for that parameter. */
  protected boundKey(step: EffectKey, call: Ast.CallExpression, fn: FnNode, depth = 0): readonly string[] | undefined {
    if ('names' in step) return step.names;
    if ('returned' in step) return this.returnedKeyNames(call.arguments[step.returned]);
    if (step.each) return this.listedKeys(call, fn, step.parameter);
    // The parameter's default, written in the function, where the call gives it nothing: a literal, another parameter
    // (`key: K = first`, what the call passes there), or, optional with none, no field (no read reaches it).
    const parameter = fn.parameters[step.parameter];
    const fallback = (): readonly string[] | undefined => {
      const initializer = parameter?.initializer;
      if (!initializer) return parameter?.questionToken ? [] : undefined;
      const other = this.unwrittenParameter(fn, initializer);
      if (other !== undefined) return other !== step.parameter && depth < 4 ? this.boundKey({ parameter: other }, call, fn, depth + 1) : undefined;
      return this.computedNames(initializer);
    };
    const given = call.arguments[step.parameter];
    if (!given) return fallback();
    const names = this.computedNames(given);
    if (names) return names;
    // A value that may be `undefined` (`undefined`, `flag ? 'done' : undefined`): its names, and the default for undefined.
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(this.skipOuter(given));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const absent = TypeFlags.Undefined | TypeFlags.Void;
    if (!members.some((member) => member.flags & absent)) return undefined;
    const known: string[] = [];
    for (const member of members) {
      if (member.flags & absent) continue;
      if (member.flags & TypeFlags.StringLiteral) known.push((member as Sync.StringLiteralType).value);
      else if (member.flags & TypeFlags.NumberLiteral) known.push(String((member as Sync.NumberLiteralType).value));
      else return undefined;
    }
    const otherwise = fallback();
    return otherwise ? [...known, ...otherwise] : undefined;
  }

  /**
   * What a function of this module does with data at parameter `index` of a type parameter (`items` true: a list of it), as
   * `checkBody` finds it, symbolic in the keys its other parameters are given. Kept per function: each call binds it.
   */
  genericEffects(fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined {
    const id = `${keyOf(fn)}:${index}:${items}${called ? `:${called}` : ''}`;
    const known = this.genericSummaries.get(id);
    // Too deep: said at the function past the depth, and marked so that no summary holding it is kept.
    if (depth > CALL_DEPTH) {
      return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it hands the data on through more functions than the compiler follows', kind: 'unfollowed', capped: true }] };
    }
    // Being walked (a function that calls itself with the data): not followed.
    if (known === null) return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it calls itself with the data', kind: 'unfollowed' }], recursive: fn };
    // A summary kept from a call nearer its own whose chain passes the depth from here (its height) is walked again, as a
    // walk that met none meets it: the function said past the depth is the same whichever call came first and whatever
    // summaries were kept. The summary stays.
    if (known && depth + (known.height ?? 0) <= CALL_DEPTH) return known;
    this.genericSummaries.set(id, null);
    // The type one item of the data has: the parameter's, or its list's items'. (A function it is given, `make: () => T`:
    // what the function returns, awaited where it returns a promise of it.)
    const parameter = fn.parameters[index];
    const given = parameter ? called ? this.calledReturn(parameter, called) : this.withoutNullish(this.typeAt(parameter)) : undefined;
    const item = given && (items ? this.listItemTypes(given)[0] : given);
    const itemId = item && this.withoutNullish(item).isTypeParameter() ? this.withoutNullish(item).id : undefined;
    const found = called && parameter ? this.calledStarts(parameter, items, called) : undefined;
    // (What awaiting the call gives is typed `Awaited<T>`: that type is an item too, or a list of them.)
    const awaitedIds = new Set(called && ['await', 'awaited'].includes(this.calledParts(called).how) && found ? found.starts.map((start) => {
      const type = this.withoutNullish(this.typeAt(start.node));
      return (items ? this.listItemTypes(type)[0] : type)?.id;
    }) : []);
    let height = 0;
    const walked = checkBody(fn, this.bodyRelations(fn, depth, (node) => {
      if (itemId === undefined) return false;
      const id = this.withoutNullish(this.typeAt(node)).id;
      return id === itemId || awaitedIds.has(id);
    },
      (each) => height = Math.max(height, each)), { index, items, ...(found ? { starts: found.starts } : {}) });
    const effects = found?.unfollowed.length ? this.handedMaker(walked, found.unfollowed, items, depth, (each) => height = Math.max(height, each)) : walked;
    if (effects.unresolved.some((each) => each.capped)) {
      if (known) this.genericSummaries.set(id, known);
      else this.genericSummaries.delete(id);
      return effects;
    }
    const kept = { ...effects, height };
    this.genericSummaries.set(id, kept);
    return kept;
  }

  /**
   * The effects of a walk from what a function a function is given returns (see `calledStarts`), with each other use of
   * that function: one handed on whole to a function of the project that takes it the same way (`outer(make)` calling
   * `inner(make)`, which calls `make()`), what that function does with the data, where it only reads it by names and keeps
   * none of it; any other, said (`unfollowed`).
   */
  private handedMaker(walked: Effects, others: readonly Unresolved[], items: boolean, depth: number, grew: (height: number) => void): Effects {
    const k = this.kind;
    const reads = [...walked.reads];
    const unresolved = [...walked.unresolved];
    for (const other of others) {
      let at: Ast.Node = other.at;
      while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
      const call = at.parent?.kind === k.CallExpression && (at.parent as Ast.CallExpression).expression !== at ? at.parent as Ast.CallExpression : undefined;
      const index = call ? call.arguments.indexOf(at as Ast.Expression) : -1;
      const fn = call && index >= 0 && !call.arguments.some((arg) => arg.kind === k.SpreadElement) ? this.onlyFunctionCalled(call) : undefined;
      const flow = fn ? this.calledFlow(fn, index) : undefined;
      const inner = fn && flow && flow.items === items && !this.calledParts(flow.called).member
        ? fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, index, items, depth + 1, flow.called) : this.host.genericEffectsFor(fn, index, items, depth + 1, flow.called)
        : undefined;
      if (!inner || inner.transfers.length || inner.reads.some((read) => read.path.some((step) => !('names' in step)))) {
        unresolved.push(other);
        continue;
      }
      grew((inner.height ?? 0) + 1);
      reads.push(...inner.reads);
      unresolved.push(...inner.unresolved);
    }
    return { ...walked, reads, unresolved };
  }

  /**
   * What `checkBody` asks of the analyzer, for a walk of `fn` `depth` calls deep: `isItem` says which values are one item of the
   * data, `grew` hears the height of each function the data is handed on to, `loose` is set for data typed loosely.
   */
  protected bodyRelations(fn: FnNode, depth: number, isItem: (node: Ast.Node) => boolean, grew: (height: number) => void, loose?: LooseRelations): Relations {
    return {
      isItem,
      kind: this.kind,
      uses: (name) => this.usesOf(name),
      keyParameter: (owner, key) => this.unwrittenParameter(owner, key),
      keyList: (owner, list) => this.unwrittenParameter(owner, list, true),
      looseAt: (call, use) => {
        const index = call.arguments.indexOf(use as Ast.Expression);
        if (index < 0) return undefined;
        const { TypeFlags } = this.host.backend.sync;
        const loose = (node: Ast.Node) => {
          const type = this.checker.getContextualType(node as Ast.Expression);
          return type && type.flags & (TypeFlags.Any | TypeFlags.Unknown) ? this.checker.typeToString(type) : undefined;
        };
        // (`refetch(target)`, `errorsOf(target)`: the generated module's entries that take any value read no field of it.)
        const entry = this.generatedEntry(call);
        if (entry === REFETCH || entry === ERRORS_OF || entry === IS_STALE || entry === IS_REFRESHING) return 'quiet';
        const callee = this.shortText(call.expression);
        const found = this.functionsCalled(call.expression);
        // (A function of the app with a body, `readRow(value: { row: unknown })`, is looked into: see `plainCallee`.)
        if (found.fns.length && found.fns.every((each) => !!each.body)) return undefined;
        const declared = found.fns.length === 1 ? found.fns[0]!.parameters[index] : undefined;
        const literal = this.skipOuter(use);
        if (literal.kind === this.kind.ObjectLiteralExpression) {
          // The property that holds the item (`{ row: xs[0] }`), by its type.
          for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
            const value = property.kind === this.kind.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
              : property.kind === this.kind.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
            const named = value && (property as Ast.PropertyAssignment | Ast.ShorthandPropertyAssignment).name;
            const name = named?.kind === this.kind.Identifier ? (named as Ast.Identifier).text : undefined;
            if (!value || name === undefined || !isItem(value)) continue;
            // (The argument typed `unknown` gives its properties no type: the argument's is the place's.)
            const typed = loose(value) ?? loose(literal);
            if (typed) return { callee, place: `"${name}" of its argument`, typed };
          }
          return undefined;
        }
        const typed = isItem(use) ? loose(use) : undefined;
        if (!typed) return undefined;
        return { callee, place: declared?.name.kind === this.kind.Identifier ? `its parameter "${this.text(declared.name)}"` : `its argument ${index + 1}`, typed };
      },
      plainCallee: (call, at) => {
        if (at < 0 || this.skipOuter(call.expression).kind !== this.kind.Identifier) return false;
        const found = this.functionsCalled(call.expression);
        if (found.unknown || found.untyped || found.params.length || !found.fns.length) return false;
        return found.fns.every((each) => {
          const parameter = each.parameters[at];
          if (!parameter || parameter.dotDotDotToken) return false;
          const type = this.withoutNullish(this.typeAt(parameter));
          const items = this.facts.isList(type) ? this.listItemTypes(type) : [];
          return !type.isTypeParameter() && !items.some((item) => this.withoutNullish(item).isTypeParameter());
        });
      },
      typedCallback: (owner, callee, at, list) => {
        const found = this.functionsCalled(callee);
        if (found.unknown || found.fns.some((each) => !!each.body)) return false;
        const signatures = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(callee)));
        return signatures.length > 0 && signatures.every((signature) =>
          at < signature.parameters.length && this.ownTypeParameterAt(owner, this.facts.parameterType(signature, at), list));
      },
      callbackParameter: (owner, call, at, list) => {
        const index = this.unwrittenParameter(owner, call.expression);
        if (index === undefined) return undefined;
        // (Given the list: by the type written there, `show: (items: readonly T[]) => R`, see `callbackTypedByOwn`.)
        if (list) return owner.parameters[index]!.type && this.callbackTypedByOwn(owner, owner.parameters[index]!.type!, at, true) ? index : undefined;
        const signatures = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(owner.parameters[index]!)));
        return signatures.length && signatures.every((signature) =>
          at < signature.parameters.length && this.ownTypeParameterAt(owner, this.facts.parameterType(signature, at))) ? index : undefined;
      },
      holdsNothing: (node) => {
        if (this.primitiveOnly(node)) return true;
        const { TypeFlags } = this.host.backend.sync;
        const primitive = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void;
        // (A generic lookup, `acc[id]` of `Record<TId, number>`: what its constraint allows.)
        const base = (type: Sync.Type) => type.flags & (TypeFlags.TypeParameter | TypeFlags.IndexedAccess) ? this.checker.getBaseConstraintOfType(type) ?? type : type;
        return this.unionMembers([base(this.typeAt(node))]).every((member) => !!(member.flags & primitive));
      },
      // (Also a key a function around this one is given, `prop(key)` returning `(x) => x[key]`: what its calls pass.)
      literalNames: (key) => this.computedNames(key) ?? this.keyFromAround(key, fn),
      builtin: (call) => this.builtinCalled(call),
      isConst: (name) => this.isConstName(name),
      builtinValue: (node, name) => {
        const symbol = node.kind === this.kind.Identifier && (node as Ast.Identifier).text === name ? this.symbolAt(node) : undefined;
        return !!symbol && this.libraryDeclarations(symbol.declarations);
      },
      callee: (call, at, list) => {
        // A name that declares the function, or a `const` of it; else every function the callee can be (a method of a
        // const object, either arm of a conditional), each followed, their effects together.
        const name = this.skipOuter(call.expression);
        const named = name.kind === this.kind.Identifier ? this.declarationOf(name) : undefined;
        const target = this.calleeFunction(call);
        const direct = !!target && (same(named, target) || (named?.kind === this.kind.VariableDeclaration && this.isConstName((named as Ast.VariableDeclaration).name) &&
            !!(named as Ast.VariableDeclaration).initializer && same(this.skipOuter((named as Ast.VariableDeclaration).initializer!), target)));
        let fns: FnNode[] = direct ? [target!] : [];
        if (!direct) {
          const found = this.functionsCalled(call.expression);
          if (found.unknown || found.untyped || found.params.length) return undefined;
          fns = found.fns.map((fn) => this.implementationOf(fn) ?? fn);
        }
        if (!fns.length) return undefined;
        const all: Effects[] = [];
        for (const fn of fns) {
          if (!fn.body || isExternalPath(fn.getSourceFile().fileName)) return undefined;
          const flow = this.genericFlow(fn, at);
          // (Data typed loosely handed on to a parameter typed loosely too: that function's walk, from there.)
          const place = !flow && loose ? this.loosePlace(fn, at, list) : undefined;
          if (!place && (!flow || flow.items !== list)) return undefined;
          const effects = place ? this.looseEffectsOf(fn, at, [], list, depth + 1)
            : fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, at, list, depth + 1) : this.host.genericEffectsFor(fn, at, list, depth + 1);
          if (!effects) return undefined;
          grew((effects.height ?? 0) + 1);
          all.push(effects);
        }
        return all.length === 1 ? all[0] : {
          reads: all.flatMap((each) => each.reads), transfers: all.flatMap((each) => each.transfers),
          sources: [...new Set(all.flatMap((each) => each.sources))], unresolved: all.flatMap((each) => each.unresolved),
        };
      },
      ...(loose ? { loose } : {}),
    };
  }
}
