/**
 * The summary of what a function of the project returns, one for each function (`summaryOf`), and the types it is
 * asked by.
 */
import type { Returned } from '../analysis-results.ts';
import { type FnNode, type Target, type Value } from '../analysis-types.ts';
import { consumerNameOn, within } from '../analyze-functions.ts';
import { CALLED, CYCLE, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isPackagePath } from '../builtins.ts';
import { type FragmentIR } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { SettledBindings } from './settled-bindings.ts';

export abstract class Summaries extends SettledBindings {
  /** Whether an object type has properties holding schema data, by type id. */
  private holding = new Map<number, boolean>();
  /** For `copyOf`: by type id. */
  private copyTypes = new Map<number, readonly string[]>();
  private summaries = new Map<string, readonly Returned[]>();
  /** Whether `summaryOf` has asked for the types of what every function of the module returns. */
  private returnsFetched = false;
  /** Data of this module's own queries that functions return, by function and member path. */
  protected ownReturns = new Map<string, Map<string, { path: readonly string[]; targets: Target[]; site: Ast.Node }>>();
  private summarizing = new Set<string>();
  /** The index of a parameter of `owner` that `node` names, when `owner` never assigns it: a key or a callback it is given (in `Sinks`). */
  protected abstract unwrittenParameter(owner: FnNode, node: Ast.Node, rest?: boolean): number | undefined;
  protected abstract returned(fn: FnNode, name: string, value: Value, carried: boolean, node: Ast.Node, path: readonly string[], depth: number, out: Returned[]): void;

  // ---------------------------------------------------------------------------
  // Return summaries: what calls of project functions give back
  // ---------------------------------------------------------------------------

  /**
   * The schema types a type is a copy of (`TypeFacts.copyOf`: `{ ...todo, extra: 1 }`, what a helper or a `map` callback
   * makes so), or a list or union of such. The checker's type of a copy is the data's (`direct`), so it is followed as the
   * data is; this says it is a copy, which may hold other data over a field (`copyAlsoHolds`).
   */
  protected copyOf(type: Sync.Type, depth = 0): readonly string[] {
    const known = this.copyTypes.get(type.id);
    if (known) return known;
    const { TypeFlags } = this.host.backend.sync;
    let names: readonly string[] = [];
    const bare = this.withoutNullish(type);
    if (depth < 3) {
      if (bare.flags & TypeFlags.Union) {
        names = [...new Set((bare as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.copyOf(member, depth + 1)))];
      } else if (this.facts.isList(bare)) {
        names = [...new Set(this.listItemTypes(bare).flatMap((item) => this.copyOf(item, depth + 1)))];
      } else {
        names = this.facts.copyOf(bare);
      }
    }
    if (depth === 0) this.copyTypes.set(type.id, names);
    return names;
  }

  /**
   * Whether values of an object type, an intersection with one (`Pick<Todo, 'text' | 'author'> & { extra?: number }`), or of
   * one member of a union, may hold schema data in their properties.
   */
  protected typeHolds(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection))) return false;
    let holds = this.holding.get(type.id);
    if (holds === undefined) {
      holds = type.flags & TypeFlags.Union
        ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.typeHolds(member))
        // (A member typed with some of a schema type's fields that holds a whole schema object, `todo: Pick<Todo, 'author'>`:
        // see `projectedSlots`.)
        : this.recordSlots(type, true).length > 0 || this.indexHolds(type) || this.projectedSlots(type).length > 0;
      this.holding.set(type.id, holds);
    }
    return holds;
  }

  /**
   * `{ [key: \`item-${number}\`]: Todo }` (an object literal with a computed key): schema data under an index signature.
   * Of a library's types, only a type literal that is nothing but index signatures (`{ [k: string]: T }`, what
   * `Object.fromEntries` returns): its members are the data. (Not `Record<K, T>`, a mapped type.)
   */
  protected indexHolds(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & TypeFlags.Object) || this.facts.isList(type)) return false;
    const symbol = type.getSymbol();
    const library = symbol?.declarations.filter((declaration) => isPackagePath(declaration.path)) ?? [];
    if (library.length && (this.checker.getPropertiesOfType(type).length || library.some((declaration) => declaration.kind !== this.kind.TypeLiteral))) return false;
    return this.checker.getIndexInfosOfType(type).some((info) => this.facts.carried(info.valueType).length > 0);
  }

  /**
   * What a function of this module returns, as far as schema data goes. Computed here,
   * where the function's own parameters resolve to its fragments, and replayed by
   * callers on what they pass (see `callResult`).
   */
  summaryOf(fn: FnNode): readonly Returned[] {
    const key = keyOf(fn);
    const known = this.summaries.get(key);
    if (known) return known;
    const name = this.functionName(fn) ?? 'this function';
    if (this.summarizing.has(key)) return [{ kind: 'opaque', why: `"${name}" returns the result of calling itself` }];
    // Operations get their names in source order, whichever module asks first.
    this.prepare();
    this.summarizing.add(key);
    // What every function of the module returns, asked together the first time: callers ask for one summary after another.
    if (!this.returnsFetched) {
      this.returnsFetched = true;
      const values = this.functions.flatMap((other) => other.body && !this.summaries.has(keyOf(other)) ? this.returnsOf(other).filter((node) => !this.primitiveOnly(node)) : []);
      this.prefetchTypes(values);
      // madeFunction and isMockValue both follow a returned identifier to its declaration.
      this.prefetchSymbols(values.map((node) => this.skipOuter(node)));
      this.facts.prefetchReturns(values.map((node) => this.typeAt(node)));
    }
    const returns = this.returnsOf(fn).filter((node) => !this.primitiveOnly(node));
    this.prefetchTypes(returns);
    const summary = this.withQueryTypes(fn, name, this.summarize(fn, name, returns, [], 0), []);
    this.summarizing.delete(key);
    this.summaries.set(key, summary);
    return summary;
  }

  /** A function literal `fn` returns, or a function declared in it that it returns by name. */
  private madeFunction(fn: FnNode, node: Ast.Node): FnNode | undefined {
    const k = this.kind;
    const expression = this.skipOuter(node);
    if (this.isFunctionLiteral(expression)) return expression;
    if (expression.kind !== k.Identifier) return undefined;
    // Only a value that can be called: a const kept from `todos.filter((todo) => ...)` holds a list, not its callback.
    if (!this.checker.getSignaturesOfType(this.withoutNullish(this.typeAt(expression)), this.host.backend.sync.SignatureKind.Call).length) return undefined;
    const made = this.functionFromDeclaration(this.declarationOf(expression));
    return made && !same(made, fn) && made.getSourceFile().fileName === this.file && within(made, fn) ? made : undefined;
  }

  /** Fills in the type each member path of the function's own query data is on. */
  private withQueryTypes(fn: FnNode, name: string, items: readonly Returned[], path: readonly string[]): Returned[] {
    return items.flatMap((item): Returned[] => {
      if (item.kind === 'function') return [{ kind: 'function', returns: this.withQueryTypes(fn, name, item.returns, [...path, CALLED]) }];
      if (item.kind === 'object') {
        const members = new Map<string, readonly Returned[]>();
        for (const [member, nested] of item.members) members.set(member, this.withQueryTypes(fn, name, nested, [...path, member]));
        return [item.list ? { kind: 'object', members, list: true } : { kind: 'object', members }];
      }
      if (item.kind !== 'query') return [item];
      const targets = this.ownReturns.get(keyOf(fn))?.get(path.join('.'))?.targets ?? [];
      const on = this.ownTypeOf(targets);
      // Several types no GraphQL type covers (the arms of `on ? closeIssue() : reopenIssue()`): a fragment for each.
      if (!on && targets.length) return [...new Set(targets.map((target) => target.set.type))].sort().map((type) => ({ kind: 'query', on: type, split: true }));
      if (!on) return [{ kind: 'opaque', why: `"${name}" returns data of types no GraphQL type covers` }];
      const whole = targets.length > 0 && targets.every((target) => this.wholeResults.has(target.root as FragmentIR) && target.set === target.root.set);
      return [whole ? { kind: 'query', on, whole } : { kind: 'query', on }];
    });
  }

  /**
   * The type a function's own query data at one member path is on: its targets' type, or one
   * that covers them all (an interface, a union); undefined when none covers them, and then
   * each type has a consumer fragment of its own (see `consumerNameOn`).
   */
  protected ownTypeOf(targets: readonly Target[]): string | undefined {
    if (targets.length && targets.every((target) => target.set.type === targets[0]!.set.type)) return targets[0]!.set.type;
    return this.schema.typeConditionFor([...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort());
  }

  protected summarize(fn: FnNode, name: string, nodes: readonly Ast.Node[], path: readonly string[], depth: number): Returned[] {
    const { TypeFlags } = this.host.backend.sync;
    const out: Returned[] = [];
    for (const node of nodes) {
      // One of two values (`flag ? a : b`, `a ?? b`, `a || b`, `ok && a`) that is not traced as one: callers read what either is.
      const branches = depth < 4 ? this.valueBranches(node) : undefined;
      if (branches) {
        const whole = this.resolve(node);
        if (!whole.targets.length && !whole.param && !whole.members && !whole.lazy && !whole.feed) {
          out.push(...this.summarize(fn, name, branches, path, depth + 1));
          continue;
        }
      }
      // A function it makes: callers read what calling it returns.
      const made = depth < 4 ? this.madeFunction(fn, node) : undefined;
      if (made) {
        const returns = this.returnsOf(made).filter((returned) => !this.primitiveOnly(returned));
        this.prefetchTypes(returns);
        const items = this.summarize(fn, name, returns, [...path, CALLED], depth + 1);
        if (items.length) out.push({ kind: 'function', returns: items });
        continue;
      }
      // A function it is given, called (`make()` of `choose<T>(a: T | undefined, make: () => T)`): what the function the
      // caller passes returns (was: nothing, and what was read of that source not fetched).
      const inner = this.skipOuter(node);
      const given = inner.kind === this.kind.CallExpression && fn.typeParameters?.length ? this.unwrittenParameter(fn, (inner as Ast.CallExpression).expression) : undefined;
      if (given !== undefined && this.inGeneric(node) && this.mentionsTypeParameter(this.typeAt(node), 0)) {
        out.push({ kind: 'slot', index: given, path: [CALLED], steps: [] });
        continue;
      }
      // A list made empty (`{ open: [] as Todo[] }`) that is filled: what is put in says what it holds (see withFills).
      if (nodes.length > 1 && this.isEmptyLiteral(node)) continue;
      // A fixture of `mock()` (a test's helper, `makeTodo('x')`): no data of a query.
      if (this.isMockValue(node)) continue;
      const carried = this.carriedAt(node).length > 0;
      // An object literal may hold functions it makes, which no type says carry data, a
      // value of a type parameter is whatever the caller passes (`<T>(t: T) => ({ item: t })`),
      // and a library's box holds what it was given (`Object.groupBy(todos, ...)`, a `Map`).
      // A function can return the caller's data or a query as unknown. An
      // object it made or got from another function can hold the data at a
      // member typed unknown. Keep the origin across local bindings too.
      const type = this.typeAt(node);
      if (!carried && !(type.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) &&
        inner.kind !== this.kind.ObjectLiteralExpression &&
        !this.typeHolds(type) && !this.heldTypenames(type).length && !this.holdsUnknown(type) &&
        !(this.inGeneric(node) && this.mentionsTypeParameter(type, 0)) && !this.madeList(node)) continue;
      const value = this.resolve(node);
      // (`cache.get(key) as T[]` beside a member of what a generic function is given: nothing follows it to the caller's data.)
      const nothing = value !== CYCLE && value.why !== REPORTED && !value.targets.length && !value.param && !value.members && !value.lazy && !value.computed && !value.feed && !value.result;
      if (!carried && nothing && !this.isEmptyLiteral(node) && !this.isNullish(node) && this.inGeneric(node) && this.mentionsTypeParameter(type, 0) &&
          fn.parameters.some((parameter) => this.holdsGenericData(this.typeAt(parameter)))) {
        out.push({ kind: 'opaque', why: value.why ??
          `"${name}" may return "${this.shortText(node)}" (${this.host.position(node)}), a value the compiler cannot follow to what it is given` });
        continue;
      }
      this.returned(fn, name, value, carried, node, path, depth, out);
    }
    return out;
  }

  /** The values an expression may be one of: both branches of a conditional, both sides of `??` and `||`, the right side of `&&`. */
  protected valueBranches(node: Ast.Node): Ast.Node[] | undefined {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind === k.ConditionalExpression) return [(inner as Ast.ConditionalExpression).whenTrue, (inner as Ast.ConditionalExpression).whenFalse];
    if (inner.kind !== k.BinaryExpression) return undefined;
    const { left, right, operatorToken } = inner as Ast.BinaryExpression;
    if (operatorToken.kind === k.QuestionQuestionToken || operatorToken.kind === k.BarBarToken) return [left, right];
    return operatorToken.kind === k.AmpersandAmpersandToken ? [right] : undefined;
  }
}
