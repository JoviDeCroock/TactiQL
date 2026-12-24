/**
 * Functions of the project that hand a key or a row on to a package, and which of the package's parameters name the
 * item type.
 */
import type { FnNode, Input } from '../analysis-types.ts';
import { MAP_KEYED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath, ITEM_CALLBACKS } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import { SelectedTypes } from './selected-types.ts';

export abstract class KeyedCallbacks extends SelectedTypes {
  /**
   * Whether a string at a position of this declared type names a field of data typed by one of the `tied` type
   * parameters: the parameter itself (or one constrained by it, `K extends keyof T`), `keyof` it, an alias applied to it
   * (`ListIteratee<T>`, `DeepKeys<TData>`, `PartialShallow<T>`), a template of those, a list of those. Not an
   * interface or a function built from it (`header: ColumnDefTemplate<HeaderContext<TData>>` takes any text).
   */
  protected keyPosition(type: Sync.Type, tied: ReadonlySet<number>, depth: number, strict = false): boolean {
    if (depth > 6) return false;
    if (tied.has(type.id)) return true;
    const { TypeFlags } = this.host.backend.sync;
    const next = (each: Sync.Type | undefined) => !!each && this.keyPosition(each, tied, depth + 1, strict);
    // An alias applied to `T` (lodash's `ListIteratee<T>`, whose strings are `PropertyName`): a key position only where
    // not `strict`; strict, only what names a key of `T` in the type itself (`keyof T`, a tied parameter).
    if (!strict && type.getAliasTypeArguments().some((arg) => tied.has(arg.id) || (arg.getAliasSymbol() !== undefined && next(arg)))) return true;
    if (type.flags & TypeFlags.UnionOrIntersection) return (type as Sync.UnionOrIntersectionType).getTypes().some(next);
    if (type.isIndexType()) return tied.has(type.getTarget().id) || next(type.getTarget());
    if (type.isTypeParameter()) return next(type.getConstraint());
    if (type.isTemplateLiteralType()) return type.getTypes().some(next);
    if (this.facts.isList(type)) return this.listItemTypes(type).some(next);
    return false;
  }

  /**
   * A built-in item method of a list of schema data handed a function whose item parameter is typed by a type parameter
   * (`todos.map(<T extends { text: string }>(x: T) => x.text)`, `todos.map(prop('text'))` of a curried `prop`): the
   * reads there are of no schema type, so nothing else sees them. Followed where the type is the function's own (see
   * `followGeneric`), with the list as the data; else, or where that leaves a use unfollowed, said.
   */
  protected genericItemCallbacks(call: Ast.CallExpression, receiver: Ast.Node): void {
    const builtin = this.builtinCalled(call);
    const given = call.arguments[0];
    if (!builtin || !ITEM_CALLBACKS.has(builtin.name) || !given || !this.carriedAt(receiver).length || !this.facts.isList(this.withoutNullish(this.typeAt(receiver)))) return;
    const found = this.functionsCalled(given);
    for (const fn of found.fns) {
      const parameter = fn.parameters[0];
      if (!fn.body || !parameter || isExternalPath(fn.getSourceFile().fileName)) continue;
      const declared = this.withoutNullish(this.typeAt(parameter));
      // (Or a type written with one, `(x: Record<K, unknown>) => x[key]` of `by<K>(key)`: no schema type either.)
      const written = !declared.isTypeParameter() && !!parameter.type && this.namesTypeParameter(parameter.type, fn);
      if (!declared.isTypeParameter() && !written) continue;
      const input: Input = { index: 0, name: undefined, expression: receiver, spread: false };
      // (The reads recorded at the function given, not at the call, which begins where the list's own field does.)
      // (A type parameter of a function around it, `(arg: T)` of `memo<T>(fn)`, or a type written with one: followed, and
      // what it leaves left to the analysis that follows calls of the functions bound around it, which may see it.)
      const own = this.genericFlow(fn, 0);
      const flow = own ?? (parameter.name.kind === this.kind.Identifier ? { index: 0, items: false } : undefined);
      // (Not its own, `(arg: T)` of `memo<T>`: followed only where the body accounts for every use, so that it says nothing of
      // its own there, the outer factory's state, `cache`, being no store of the caller's; else said here, as for its own.)
      const clean = !own && flow && fn.getSourceFile().fileName === this.file && !this.genericEffects(fn, 0, false, 0)?.unresolved.length;
      if (flow && (own || clean) && this.followGeneric(input, call, fn, given, flow)) continue;
      // (A type written with one that the walk does not account for, `readonly [U, number]` of `U extends { text: string }`:
      // left to the analysis before this one, which reads it by what the type says.)
      if (written) continue;
      // (Not its own, and only a key of the wrapper's own map and an argument of the function the wrapper is given, `memo(fn)`'s
      // `cache.get(arg)` and `fn(arg)`: what that function's written parameter type says it reads, as for a call of it.)
      if (!own && this.keyedForwardSelects(receiver, given, fn, parameter)) continue;
      this.report('error', codes.slotNotTraceable, receiver,
        `"${this.text(call.expression)}" hands each item of "${this.text(receiver)}" to "${this.shortText(given)}", whose parameter "${this.shortText(parameter.name)}" ` +
          `is typed by a type parameter, and the compiler does not follow what it reads there, so it is not fetched. Type the parameter with the fields it ` +
          `reads, or read them in a function written in the call.`,
        { recipe: 'type-with-fields' });
    }
  }

  /**
   * Items of a list handed to a callback whose parameter is typed by a type parameter of a function around it, where every
   * use of it is a key of a map that function keeps to itself or an argument of a function it is given (see
   * `keyedAndForwarded`): selected by the written parameter type of each function bound there, the one this call of the
   * wrapper is given where it is written in the call (`todos.map(memo(textOf))`), else every one its calls are given. False,
   * selecting nothing, where any of them is not one with a written type of its own.
   */
  private keyedForwardSelects(receiver: Ast.Node, given: Ast.Node, fn: FnNode, parameter: Ast.ParameterDeclaration): boolean {
    const place = this.keyedAndForwarded(fn, parameter);
    if (!place) return false;
    const made = this.skipOuter(given);
    const passed = made.kind === this.kind.CallExpression && (made as Ast.CallExpression).arguments.length > place.index &&
      !(made as Ast.CallExpression).arguments.some((arg) => arg.kind === this.kind.SpreadElement) && same(this.onlyFunctionCalled(made as Ast.CallExpression), place.owner)
      ? this.functionsCalled((made as Ast.CallExpression).arguments[place.index]!) : undefined;
    const binders = passed ? { ...passed, overflow: false } : this.host.bindersOf(place.owner, place.index, []);
    if (!binders.fns.length || binders.overflow || binders.unknown || binders.untyped || (passed && passed.params.length)) return false;
    const types: Sync.Type[] = [];
    for (const binder of binders.fns) {
      const taken = binder.parameters[place.at];
      if (!taken?.type || taken.dotDotDotToken || this.namesTypeParameter(taken.type, binder)) return false;
      const type = this.withoutNullish(this.typeAt(taken));
      if (this.isLoose(type) || type.isTypeParameter()) return false;
      types.push(type);
    }
    const targets = this.resolve(receiver).targets;
    if (!targets.length) return false;
    for (const type of types) this.selectExpected(targets, type, receiver, undefined, 0);
    return true;
  }

  /**
   * Where every use of a callback's parameter is a key of a `Map` or `WeakMap` declared in a function around it and used
   * only by `get`, `set`, `has` and `delete` (`cache.has(arg)`, `cache.set(arg, ...)`), or an argument at one place of
   * a parameter of a function around it that is never assigned (`fn(arg)` in `memo(fn)`): that parameter and place.
   */
  private keyedAndForwarded(fn: FnNode, parameter: Ast.ParameterDeclaration): { owner: FnNode; index: number; at: number } | undefined {
    const k = this.kind;
    if (parameter.name.kind !== k.Identifier) return undefined;
    let target: { owner: FnNode; index: number; at: number } | undefined;
    for (const use of this.usesOf(parameter.name as Ast.Identifier)) {
      const call = use.parent;
      if (call?.kind !== k.CallExpression) return undefined;
      const at = (call as Ast.CallExpression).arguments.indexOf(use as Ast.Expression);
      if (at < 0) return undefined;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      if (callee.kind === k.PropertyAccessExpression) {
        if (at !== 0 || !MAP_KEYED.has((callee as Ast.PropertyAccessExpression).name.text) || !this.privateMap((callee as Ast.PropertyAccessExpression).expression, fn)) return undefined;
        continue;
      }
      let found: { owner: FnNode; index: number; at: number } | undefined;
      for (let up: Ast.Node | undefined = fn.parent; up && !found; up = up.parent) {
        if (!this.isFnNode(up)) continue;
        const index = this.unwrittenParameter(up as FnNode, callee);
        if (index !== undefined) found = { owner: up as FnNode, index, at };
      }
      if (!found || (target && (target.owner !== found.owner || target.index !== found.index || target.at !== found.at))) return undefined;
      target = found;
    }
    return target;
  }

  /** Whether a name is a `Map` or `WeakMap` declared by a `const` in a function around `fn`, used only by `get`, `set`, `has` and `delete`. */
  private privateMap(node: Ast.Node, fn: FnNode): boolean {
    const k = this.kind;
    const name = this.skipOuter(node);
    if (name.kind !== k.Identifier) return false;
    const symbol = this.checker.getNonNullableType(this.typeAt(name)).getSymbol();
    if (!symbol || !['Map', 'WeakMap'].includes(symbol.name)) return false;
    let declared: Ast.Identifier | undefined;
    for (let up: Ast.Node | undefined = fn.parent; up && !declared; up = up.parent) {
      if (!this.isFnNode(up) || (up as FnNode).body?.kind !== k.Block) continue;
      for (const statement of ((up as FnNode).body as Ast.Block).statements) {
        if (statement.kind !== k.VariableStatement || !((statement as Ast.VariableStatement).declarationList.flags & this.host.backend.ast.NodeFlags.Const)) continue;
        for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
          if (declaration.name.kind === k.Identifier && (declaration.name as Ast.Identifier).text === (name as Ast.Identifier).text &&
              this.symbolAt(declaration.name) === this.symbolAt(name)) declared = declaration.name as Ast.Identifier;
        }
      }
    }
    if (!declared) return false;
    return this.usesOf(declared).every((use) => {
      const access = use.parent;
      return access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, use) &&
        MAP_KEYED.has((access as Ast.PropertyAccessExpression).name.text) && access.parent?.kind === k.CallExpression &&
        same((access.parent as Ast.CallExpression).expression, access);
    });
  }

  /**
   * The functions bound to a parameter of a function around `fn` that `fn` hands its rest parameter to whole, as its
   * only use (`(...args) => func(...args)` in `debounce(func)`): what the factory's calls pass there. Undefined where the
   * rest parameter has another use, or nothing is bound.
   */
  protected forwardedTo(rest: Ast.ParameterDeclaration, fn: FnNode): FnNode[] | undefined {
    if (rest.name.kind !== this.kind.Identifier) return undefined;
    const uses = this.usesOf(rest.name as Ast.Identifier);
    let target: { owner: FnNode; index: number } | undefined;
    for (const use of uses) {
      const spread = use.parent;
      const call = spread?.parent;
      if (spread?.kind !== this.kind.SpreadElement || call?.kind !== this.kind.CallExpression || (call as Ast.CallExpression).arguments[0] !== spread) return undefined;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      if (callee.kind !== this.kind.Identifier) return undefined;
      let found: { owner: FnNode; index: number } | undefined;
      for (let up: Ast.Node | undefined = fn.parent; up && !found; up = up.parent) {
        if (!this.isFnNode(up)) continue;
        const index = this.unwrittenParameter(up as FnNode, callee);
        if (index !== undefined) found = { owner: up as FnNode, index };
      }
      if (!found || (target && (target.owner !== found.owner || target.index !== found.index))) return undefined;
      target = found;
    }
    if (!target) return undefined;
    const fns = this.host.bindersOf(target.owner, target.index, []).fns;
    return fns.length ? [...fns] : undefined;
  }

  /** Whether a written type names a type parameter of `fn` or of a function around it (`Record<K, unknown>`). */
  protected namesTypeParameter(type: Ast.Node, fn: FnNode): boolean {
    const names = new Set<string>();
    for (let up: Ast.Node | undefined = fn; up; up = up.parent) {
      if (this.isFnNode(up)) for (const declared of (up as FnNode).typeParameters ?? []) names.add(declared.name.text);
    }
    let found = false;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === this.kind.TypeReference && (node as Ast.TypeReferenceNode).typeName.kind === this.kind.Identifier &&
          names.has(((node as Ast.TypeReferenceNode).typeName as Ast.Identifier).text)) found = true;
      else node.forEachChild(visit);
    };
    visit(type);
    return found;
  }

  /** A key a function around `fn` is given (`key` of `prop(key)` in the function it returns): the keys its calls pass. */
  protected keyFromAround(key: Ast.Node, fn: FnNode): string[] | undefined {
    const name = this.skipOuter(key);
    if (name.kind !== this.kind.Identifier) return undefined;
    // (A parameter of a function around `fn`, by the uses of its name.)
    for (let up: Ast.Node | undefined = fn.parent; up; up = up.parent) {
      if (!this.isFnNode(up)) continue;
      const parameter = (up as FnNode).parameters.find((each) => each.name.kind === this.kind.Identifier && (each.name as Ast.Identifier).text === (name as Ast.Identifier).text);
      if (parameter) return this.usesOf(parameter.name as Ast.Identifier).some((use) => same(use, name)) ? this.keysPassed(name) : undefined;
    }
    return undefined;
  }

  /** The one function of the project with a body a call whose callee the checker names no declaration of runs (`memoPick(...)`). */
  protected onlyFunctionCalled(call: Ast.CallExpression): FnNode | undefined {
    const found = this.functionsCalled(call.expression);
    if (found.unknown || found.untyped || found.params.length || found.fns.length !== 1) return undefined;
    const fn = this.implementationOf(found.fns[0]!) ?? found.fns[0]!;
    return fn.body && !isExternalPath(fn.getSourceFile().fileName) ? fn : undefined;
  }

  /** Whether a rest parameter's type is made of a type parameter: one (`...args: A`) or a list of one (`...items: T[]`). */
  protected genericRest(parameter: Ast.ParameterDeclaration): boolean {
    const type = this.withoutNullish(this.typeAt(parameter));
    if (type.isTypeParameter()) return true;
    const items = this.facts.isList(type) ? this.listItemTypes(type) : [];
    return items.length === 1 && this.withoutNullish(items[0]!).isTypeParameter();
  }

  /** Whether a call names the function it runs by that function's own name (`pick(...)` of `function pick`), or a method of it. */
  protected namesItsFunction(call: Ast.CallExpression, fn: FnNode): boolean {
    const callee = this.skipOuter(call.expression);
    const name = callee.kind === this.kind.Identifier ? (callee as Ast.Identifier).text
      : callee.kind === this.kind.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
    const own = (fn as Ast.FunctionDeclaration).name;
    return !!name && own?.kind === this.kind.Identifier && (own as Ast.Identifier).text === name;
  }

  /** Whether a call spreads lists only into the rest parameter of a generic function of the project (`...items: T[]`). */
  protected spreadsIntoGenericRest(call: Ast.CallExpression): boolean {
    if (call.kind !== this.kind.CallExpression) return false;
    const fn = this.onlyFunctionCalled(call);
    const rest = fn ? fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) : -1;
    return rest >= 0 && this.genericRest(fn!.parameters[rest]!) && call.arguments.every((arg, at) => arg.kind !== this.kind.SpreadElement || at >= rest);
  }

  /** Whether a call runs a generic function of the project that has no rest parameter (`pick(...args)`). */
  protected genericWithoutRest(call: Ast.CallExpression): boolean {
    if (call.kind !== this.kind.CallExpression) return false;
    const found = this.functionsCalled(call.expression);
    const fn = found.fns.length === 1 && !found.unknown ? this.implementationOf(found.fns[0]!) ?? found.fns[0] : undefined;
    return !!fn?.body && !!fn.typeParameters?.length && !fn.parameters.some((parameter) => !!parameter.dotDotDotToken) && !isExternalPath(fn.getSourceFile().fileName);
  }
}
