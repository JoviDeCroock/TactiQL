/**
 * Layer 20 of the chain listed at the top of analyze.ts, the section "Return summaries:
 * what calls of project functions give back" of a module's analysis: what calls of project
 * functions give back: a function's return summary, the callees and callers of a call, consumer
 * bases, and signal and state hooks. What it calls further up the chain is declared as abstract
 * members in the layers below, or here when no other layer calls it.
 */
import { dirname } from 'node:path';
import type { Lost, Returned, ReturnStep } from './analysis-results.ts';
import { ANY_FIELD, type CalleeTarget, type CallLike, type ComputedMember, type FnNode, type Target, type Value } from './analysis-types.ts';
import { consumerNameOn, dedupeTargets, dependsOnVariable, lazyValue, within } from './analyze-functions.ts';
import { CALLED, COMPUTED, CYCLE, EMPTY, NOTHING_PASSED, RENDER_HOOK_PACKAGES, RENDER_HOOKS, REPORTED, SIGNAL_MODULE, SIGNAL_PATH, SIGNAL_TYPES } from './analyze-tables.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { BindingWrites, type BindingRound } from './binding-writes.ts';
import { isExternalPath, isPackagePath } from './builtins.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import type { Called, Effects, Unresolved } from './generic-effects.ts';
import { createSelectionSet, type FragmentIR, type SelectionSet } from '../ir.ts';
import { graphqlName } from '../project/module-names.ts';
import { MANIFESTS } from '../shared/own-packages.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import type { Lazy } from '../checker/text-reads.ts';

export abstract class ReturnSummaries extends BindingWrites {
  /** Whether the symbols of all callees were fetched (see `callersOf`). */
  private calleesFetched = false;
  private callsByTarget?: ReadonlyMap<string, readonly (Ast.CallExpression | Ast.TaggedTemplateExpression)[]> | null;
  /** Whether an object type has properties holding schema data, by type id. */
  private holding = new Map<number, boolean>();
  /** For `copyOf`: by type id. */
  private copyTypes = new Map<number, readonly string[]>();
  /** Whether a property name (`value`, `peek`) is a member of a signal (see `isSignalMember`). */
  private signalMembers = new Map<string, boolean>();
  private summaries = new Map<string, readonly Returned[]>();
  /** Whether `summaryOf` has asked for the types of what every function of the module returns. */
  private returnsFetched = false;
  /** Data of this module's own queries that functions return, by function and member path. */
  private ownReturns = new Map<string, Map<string, { path: readonly string[]; targets: Target[]; site: Ast.Node }>>();
  private summarizing = new Set<string>();
  private bases: Map<string, string> | undefined;

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** Whether a node is a call, with no arguments, of a parameter of `fn` that it never assigns (`make()`) (in `PackageForms`). */
  protected abstract calledParameter(node: Ast.Node, fn: FnNode): boolean;
  protected abstract checkLooseGetter(call: Ast.CallExpression, type: Sync.Type): void;
  /** What a function of this module does with data at parameter `index` of a type parameter (`items` true: a list of it), as `checkBody` finds it, symbolic in the keys its other parameters are given. Kept per function: each call binds it (in `PackageForms`). */
  abstract genericEffects(fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined;
  /** Where a function of the project takes data at a position of one of its own type parameters: as the value (`row: T`) or as the items of a list (`items: readonly T[]`). Undefined anywhere else, where its parameter's type says what it reads (in `PackageForms`). */
  protected abstract genericFlow(fn: FnNode, index: number, rest?: boolean): { index: number; items: boolean } | undefined;
  /** What a call of a generic function of the project returns where its summary loses the data (`groupBy(todos, key)` returning a `Record` it fills, `keyBy`): when its body confirms that each value it returns is an item it was given, a list or a container of them that it made and put nothing else into (see `checkBody`), the result holds the items of what the call passes there, and nothing else. Undefined when any use of the data in the body is not accounted for, or a value it returns is not one of those (in `PackageForms`). */
  protected abstract heldResult(call: Ast.CallExpression, fn: FnNode): Value | undefined;
  /** The index of a parameter of `owner` that `node` names, when `owner` never assigns it: a key or a callback it is given (in `PackageForms`). */
  protected abstract unwrittenParameter(owner: FnNode, node: Ast.Node, rest?: boolean): number | undefined;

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
  private ownTypeOf(targets: readonly Target[]): string | undefined {
    if (targets.length && targets.every((target) => target.set.type === targets[0]!.set.type)) return targets[0]!.set.type;
    return this.schema.typeConditionFor([...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort());
  }

  private summarize(fn: FnNode, name: string, nodes: readonly Ast.Node[], path: readonly string[], depth: number): Returned[] {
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
      this.returned(fn, name, this.resolve(node), carried, node, path, depth, out);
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

  private returned(
    fn: FnNode,
    name: string,
    value: Value,
    carried: boolean,
    node: Ast.Node,
    path: readonly string[],
    depth: number,
    out: Returned[],
  ): void {
    const opaque = (why: string, lost?: Lost) => void out.push(lost ? { kind: 'opaque', why, lost } : { kind: 'opaque', why });
    if (value.why === REPORTED) return opaque(REPORTED);
    let own = false;
    for (const target of value.targets) {
      const root = target.root;
      // Data of an operation this module starts, or that a function it calls returns (a
      // consumer fragment): callers read it through consumer fragments of their own.
      if (root.kind === 'operation' || (root.kind === 'fragment' && this.consumers.has(root))) {
        let byPath = this.ownReturns.get(keyOf(fn));
        if (!byPath) this.ownReturns.set(keyOf(fn), (byPath = new Map()));
        const pathKey = path.join('.');
        let entry = byPath.get(pathKey);
        if (!entry) byPath.set(pathKey, (entry = { path, targets: [], site: node }));
        if (!entry.targets.includes(target)) entry.targets.push(target);
        own = true;
        continue;
      }
      const owned = root.kind === 'fragment' && this.fragmentFns.get(root) === fn;
      const slot = owned ? this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
      const steps = slot && this.stepsTo(root.set, target.set);
      if (!slot || !steps) {
        // State a hook keeps, set by a function it hands out with what that function is given.
        const other = root.kind === 'fragment' ? this.fragmentFns.get(root) : undefined;
        const taken = other && !same(other, fn) && within(other, fn) ? this.entryOf(other)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
        const parameter = taken && other!.parameters[taken.index];
        // A closure over the data of the function around it (`const who = () => todo.author`): what to write instead.
        const around = !parameter && other && !same(other, fn) && within(fn, other) ? this.entryOf(other)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
        const aroundName = around && other!.parameters[around.index]!.name;
        const held = around && [aroundName!.kind === this.kind.Identifier ? this.text(aroundName!) : undefined, ...around.path].filter((part) => part !== undefined).join('.');
        opaque(parameter
          ? `"${name}" may return what a function written in it is given ("${this.shortText(parameter.name)}", at ${this.host.position(other!)}), and the compiler does not follow that to where the function is called. ` +
            `Keep the id of the object in "${name}" and look it up in the query's data where it is read, or keep plain values, one for each field that is edited`
          : held
            ? `"${name}" returns data of "${held}", which it takes from the function around it, not through its parameters, and the compiler ` +
              `follows what a function returns only from what it is given. Read the fields of "${held}" where "${name}" is called, or give ` +
              `"${name}" the data as a parameter and pass it there: const ${name} = (data: ${around!.on}) => ...; ${name}(${held})`
            : `"${name}" returns data it does not get through its parameters`);
        continue;
      }
      const variable = steps.find((step) => step.args.some(dependsOnVariable));
      if (variable) {
        // (Passing constants does not help: the arguments are its parameters wherever it is called.)
        opaque(`"${name}" returns a field read with arguments that depend on its parameters ("${variable.name}"). Read "${variable.name}" ` +
          `where "${name}" is called, in place of the call, or give it arguments in "${name}" that do not depend on its parameters`);
        continue;
      }
      out.push({ kind: 'slot', index: slot.index, path: slot.path, steps });
    }
    if (own) out.push({ kind: 'query', on: '' });
    if (value.param) {
      if (same(value.param.fn, fn)) out.push({ kind: 'slot', index: value.param.index, path: value.param.path, steps: [] });
      else {
        // A function written in it, handed out (`const { paginate } = usePages()`): what a call of it returns is followed
        // where it is called by name, in the function that writes it.
        const handed = within(value.param.fn, fn) ? this.functionName(value.param.fn) : undefined;
        opaque(handed
          ? `"${name}" returns "${handed}", a function written in it, and the compiler follows what such a function returns of the ` +
            `data it is given only where it is called by name in the function that writes it. Write "${handed}" at module level, ` +
            `with what it takes from "${name}" as a parameter, and call it by name: ${handed}(data, ...)`
          : `"${name}" returns an object it does not get through its parameters`);
      }
    }
    // Fields a copy of the data writes anew where the value has no members of its own (`Object.assign({}, todo, { author })`, a
    // list of such copies, see `Target.written`): what they are written as is what the caller reads there.
    const anew = new Set(value.targets.flatMap(({ written }) => [...written?.keys() ?? []]).filter((field) => !value.members?.has(field) && !value.lazy?.has(field) &&
      !(field === ANY_FIELD && value.computed?.length)));
    if ((value.members || value.lazy || anew.size) && depth < 4) {
      const members = new Map<string, readonly Returned[]>();
      for (const field of anew) {
        const written = this.writtenAnew(value.targets, field);
        const summary: Returned[] = [];
        if (written) this.returned(fn, name, written, false, node, [...path, field === ANY_FIELD ? COMPUTED : field], depth + 1, summary);
        if (summary.length) members.set(field === ANY_FIELD ? COMPUTED : field, summary);
      }
      // The summary of each named member needs its own type, including
      // literal members that the flow checks can leave out.
      if (value.members && value.members.size > 1) this.prefetchTypes([...value.members.values()].flat());
      for (const [member, nodes] of value.members ?? []) {
        const summary = this.summarize(fn, name, nodes, [...path, member], depth + 1);
        if (summary.length) members.set(member, summary);
      }
      for (const [member, get] of value.lazy ?? []) {
        const summary: Returned[] = [];
        this.returned(fn, name, get(), false, node, [...path, member], depth + 1, summary);
        if (summary.length) members.set(member, summary);
      }
      // Properties under keys it cannot name: callers may read any of them under any key.
      const computed: Returned[] = [];
      for (const { get } of value.computed ?? []) this.returned(fn, name, get(), false, node, [...path, COMPUTED], depth + 1, computed);
      if (computed.length) members.set(COMPUTED, [...(members.get(COMPUTED) ?? []), ...computed]);
      if (members.size || value.members || value.lazy) out.push(value.page || (anew.size && this.facts.isList(this.withoutNullish(this.typeAt(node)))) ? { kind: 'object', members, list: true } : { kind: 'object', members });
      if (value.open) opaque(`"${name}" returns an object with properties the compiler cannot follow`);
    }
    // A feed (`Pages<Todo>`) carries its pages' types; they are summarized as `pages`.
    // A list of objects the code made (`todos.map((todo) => ({ todo }))`) is summarized by its members.
    if (carried && !value.targets.length && !value.param && !value.feed && !value.page && !value.lazy?.has('pages')) {
      opaque(value.why ?? `"${name}" returns "${this.text(node)}", which cannot be traced`, value.lost ?? this.lossIn(node));
    }
  }

  /** The fields from a slot's selection down to one of its nested selections. */
  private stepsTo(from: SelectionSet, to: SelectionSet): ReturnStep[] | undefined {
    if (from === to) return [];
    for (const field of from.fields.values()) {
      if (!field.set) continue;
      const rest = this.stepsTo(field.set, to);
      if (rest) return [{ name: field.name, key: field.key, args: field.args, on: this.schema.possibleTypes(from.type) }, ...rest];
    }
    for (const inline of from.inline.values()) {
      const rest = this.stepsTo(inline, to);
      if (rest) return rest;
    }
    return undefined;
  }

  /**
   * The result of calling a project function: its summary replayed on what this call
   * passes, so reads of the result select on the caller's own data.
   */
  /**
   * What a method call returns when the method that runs may be one of several of the project
   * (`functionsRun`): each one's result together. Undefined when it is the one declared, or
   * not a method of the project.
   */
  protected dispatchedMethods(call: Ast.CallExpression): Value | undefined {
    const callee = this.skipOuter(call.expression);
    if (this.calleeMember(callee)?.name === undefined || !this.memberImplementations(callee)) return undefined;
    const found = this.functionsRun(callee);
    const declared = this.calleeFunction(call);
    if (!found.unknown && !found.params.length && found.fns.length === 1 && declared && same(declared, found.fns[0]!)) return undefined;
    // No code of the project at all (an interface's method on a parameter): what the declaration says, below.
    if (!found.fns.length) return undefined;
    if (found.unknown || found.params.length) {
      const what = found.unknown ? this.foreignText(found.unknown) : this.text(callee);
      return {
        targets: EMPTY.targets,
        why: `"${this.text(call.expression)}" may run a method the compiler cannot see (${what}${found.unknown ? `, ${this.host.position(found.unknown)}` : ''}), ` +
          'so it cannot tell where what it returns comes from. Have every class or object that may be the receiver declare the method with its code, ' +
          'or pass the data itself instead of an object whose method returns it',
      };
    }
    return this.mergeLost(found.fns.map((fn) => this.callResult(call, fn) ?? EMPTY));
  }

  protected callResult(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, args?: readonly Ast.Node[]): Value | undefined {
    const summary = this.host.summaryFor(fn);
    // A summary that finds no data in what the function returns, or loses it, where the body confirms the result holds
    // only the items given (see `heldResult`).
    const held = !args && call.kind === this.kind.CallExpression && (!summary.length || summary.some((returned) => returned.kind === 'opaque'))
      ? this.heldResult(call as Ast.CallExpression, fn) : undefined;
    if (held) return held;
    const beside = !args && call.kind === this.kind.CallExpression ? this.besideResult(call as Ast.CallExpression, fn) : undefined;
    if (beside) return beside;
    if (!summary.length) return undefined;
    return this.mergeLost(summary.map((returned) => this.fromReturned(returned, call, fn, [], args)));
  }

  /**
   * What a call of a generic function of the project returns when its body puts a value nothing follows beside the data it
   * is given (`(cache.get('last') ?? fallback) as T`) and the result can hold schema data: data the compiler cannot tell the
   * source of, so a read of it is TACTIQL1001 rather than a field selected on the argument alone. Undefined otherwise, also
   * where the body lets the data escape, which is said at the call (see `reportEscape`).
   */
  private besideResult(call: Ast.CallExpression, fn: FnNode): Value | undefined {
    if (!fn.body || !fn.typeParameters?.length || call.arguments.some((arg) => arg.kind === this.kind.SpreadElement)) return undefined;
    let beside: Unresolved | undefined;
    for (const [index, arg] of call.arguments.entries()) {
      const flow = this.genericFlow(fn, index);
      if (!flow || !this.carriedAt(arg).length) continue;
      const effects = fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, index, flow.items, 0) : this.host.genericEffectsFor(fn, index, flow.items, 0);
      if (!effects || effects.unresolved.some((each) => each.kind === 'escape')) return undefined;
      // (A call of a function the caller passes, `make()`: the summary follows what it returns, see `summarize`.)
      beside ??= effects.unresolved.find((each) => each.kind === 'beside' && !this.calledParameter(each.at, fn));
    }
    if (!beside || (!this.carriedAt(call).length && !this.typeHolds(this.typeAt(call)))) return undefined;
    const where = beside.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(beside.at)}` : this.host.position(beside.at);
    return {
      targets: EMPTY.targets,
      why: `it is what "${this.shortText(call.expression)}" returns, which may also be "${this.shortText(beside.at)}" (${where}), a value the compiler ` +
        `cannot follow. Pass that value to "${this.shortText(call.expression)}" as a parameter, or read the fields before the call`,
    };
  }

  /**
   * Whether a call returns schema data, or a list, promise or other container of it (`loadTodo()`, `getRows()`), and not
   * a value that holds something else (`makeColumns()`'s columns). From what `carriedAt` asked of the call's type: its
   * union's members, and each reference's type arguments.
   */
  protected returnsSchemaData(call: Ast.CallExpression): boolean {
    const type = this.typeAt(call);
    const members = type.flags & this.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => this.facts.direct(member).length > 0 ||
      (member.isTypeReference() && this.facts.typeArguments(member).some((argument) => this.facts.direct(argument).length > 0)));
  }

  /**
   * What a tagged template evaluates to: what its tag returns, as a call's result (QA13 #7, #8: `tag\`${generic\`${todo}\`}\``
   * selected only `__typename`): each function the tag may be, given the strings and then each substitution. A tag the
   * compiler cannot follow to its functions returns what it cannot trace.
   */
  protected resolveTagged(node: Ast.TaggedTemplateExpression): Value {
    const found = this.functionsCalled(node.tag);
    if (!found.unknown && !found.params.length && found.fns.length) {
      const results = found.fns.map((fn) => this.callResult(node, this.implementationOf(fn) ?? fn));
      if (results.every((result) => !!result)) return this.mergeLost(results as Value[]);
    }
    if (!this.carriedAt(node).length && !this.typeHolds(this.typeAt(node))) return EMPTY;
    return {
      targets: EMPTY.targets,
      why: `it is what the tag "${this.shortText(node.tag)}" returns, and the compiler follows what a tag returns only where it names its functions ` +
        '(a function, a const, a property of a const object). Call it by its name, or read the fields before the tag',
    };
  }

  /** A call's arguments; a tagged template's are its strings, then each substitution. */
  protected argumentsOf(call: Ast.CallExpression | Ast.TaggedTemplateExpression): readonly Ast.Node[] {
    if (call.kind !== this.kind.TaggedTemplateExpression) return (call as Ast.CallExpression).arguments;
    const template = (call as Ast.TaggedTemplateExpression).template;
    const spans = template.kind === this.kind.TemplateExpression ? (template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : [];
    return [template, ...spans];
  }

  /** What a call runs, as written: its callee, or a tagged template's tag. */
  protected calleeOf(call: Ast.CallExpression | Ast.TaggedTemplateExpression): Ast.Node {
    return call.kind === this.kind.TaggedTemplateExpression ? (call as Ast.TaggedTemplateExpression).tag : (call as Ast.CallExpression).expression;
  }

  /** (`args`: what `fn`'s parameters get, where the call does not pass them as written: a call of what .bind() made.) */
  protected fromReturned(
    returned: Returned,
    call: Ast.CallExpression | Ast.TaggedTemplateExpression,
    fn: FnNode,
    path: readonly string[],
    args?: readonly Ast.Node[],
  ): Value {
    switch (returned.kind) {
      case 'opaque':
        return returned.lost ? { targets: EMPTY.targets, why: returned.why, lost: returned.lost } : { targets: EMPTY.targets, why: returned.why };
      case 'query': {
        // (A tag named where it is used gets its consumer fragment as a call by name does.)
        const consumer = this.consumerFragment(call, fn, path, returned.on, returned.split);
        if (consumer && returned.whole) this.wholeResults.add(consumer);
        if (consumer) return { targets: [{ set: consumer.set, root: consumer }] };
        const name = this.functionName(fn) ?? 'the function';
        const elsewhere = this.calleeMember(this.calleeOf(call)) && fn.getSourceFile() !== this.sourceFile;
        return {
          targets: EMPTY.targets,
          why: `"${this.text(this.calleeOf(call))}" may run "${name}" (or any function of its type), which returns data of its own query, and only calls the compiler can follow ` +
            `to it get their reads added to that query: ${elsewhere ? `export "${name}" by itself and call it by its name (${name}(...)), not as a property of an object of another module`
              : `call it by name (${name}(...)), through a const, a property of a const object, or a conditional`}`,
        };
      }
      case 'function': {
        const result = lazyValue(() => this.mergeLost(returned.returns.map((item) => this.fromReturned(item, call, fn, [...path, CALLED], args))));
        return { targets: EMPTY.targets, result };
      }
      case 'object': {
        const lazy = new Map<string, Lazy<Value>>();
        let computed: ComputedMember[] | undefined;
        for (const [name, members] of returned.members) {
          const get = lazyValue(() => this.mergeLost(members.map((member) => this.fromReturned(member, call, fn, [...path, name], args))));
          if (name === COMPUTED) computed = [{ get }];
          else lazy.set(name, get);
        }
        return returned.list ? { targets: EMPTY.targets, lazy, computed, page: true } : { targets: EMPTY.targets, lazy, computed };
      }
      case 'slot': {
        const arg = (args ?? this.argumentsOf(call))[returned.index];
        // Not passed, where the parameter is then undefined or a default that holds no object (`defaultValue = undefined`).
        const parameter = fn.parameters[returned.index];
        if (!arg && parameter && !parameter.dotDotDotToken && (!parameter.initializer || this.primitiveOnly(parameter.initializer) ||
            this.skipOuter(parameter.initializer).kind === this.kind.Identifier && (this.skipOuter(parameter.initializer) as Ast.Identifier).text === 'undefined') &&
            returned.path[0] !== CALLED) return EMPTY;
        if (!arg || arg.kind === this.kind.SpreadElement) {
          return {
            targets: EMPTY.targets,
            why: `"${this.text(this.calleeOf(call))}" returns what is passed as its argument ${returned.index + 1}, and this call does not pass it`,
          };
        }
        let value: Value;
        let segments = returned.path;
        if (segments[0] === CALLED) {
          // What the function passed there returns, written in place or declared in this module (a function out of sight
          // that returns data is said by `returnSources`, naming it).
          const sources = this.returnSources([arg]);
          if (typeof sources === 'string') return { targets: EMPTY.targets, why: sources };
          value = this.union(sources);
          segments = segments.slice(1);
        } else {
          value = this.resolve(arg);
        }
        for (const segment of segments) {
          if (value.why && !value.targets.length) break;
          value = this.memberOf(value, segment, arg, undefined);
        }
        if (!returned.steps.length) return value;
        let targets = value.targets;
        if (!targets.length) return { targets, why: value.why ?? `"${this.text(arg)}" cannot be traced` };
        for (const step of returned.steps) targets = this.selectField(targets, step.on, step.name, call, step);
        return { targets };
      }
    }
  }

  /**
   * Whether a call runs `fn` in a way its module finds the call (see
   * `Compiler.consumersOf`): by its name, through imports, or through bindings that do
   * not change (see `calledFunctions`).
   */
  private callsFunction(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode): boolean {
    if (same(this.directCallee(call), fn)) return true;
    return !!this.calledFunctions(this.calleeOf(call))?.some((other) => same(other, fn));
  }

  /**
   * The functions a callee runs, followed through bindings that cannot change: a `const`
   * initialized with one (`const useData = useViewer`), a property of a `const` object
   * literal the module does not write (`const hooks = { useViewer }`, `hooks.useViewer`),
   * and both branches of a conditional. Undefined when any of them cannot be followed.
   * Only syntax the hook's module follows back from the function is accepted, so both
   * agree on which calls read its data.
   */
  calledFunctions(expression: Ast.Node, depth = 0): FnNode[] | undefined {
    if (depth > 6) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node)) return [node];
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      const whenTrue = this.calledFunctions(conditional.whenTrue, depth + 1);
      const whenFalse = whenTrue && this.calledFunctions(conditional.whenFalse, depth + 1);
      return whenTrue && whenFalse && [...whenTrue, ...whenFalse.filter((fn) => !whenTrue.some((other) => same(other, fn)))];
    }
    const fromDeclaration = (declaration: Ast.Node | undefined): FnNode[] | undefined => {
      if (!declaration) return undefined;
      if (this.isFnNode(declaration)) return declaration.body ? [declaration] : undefined;
      // `const [run] = useAction(fn)`: `run` runs `fn`.
      if (declaration.kind === k.BindingElement) {
        const action = this.functionFromDeclaration(declaration);
        const pattern = declaration.parent?.parent;
        return action && pattern?.kind === k.VariableDeclaration && this.isConstName((pattern as Ast.VariableDeclaration).name) ? [action] : undefined;
      }
      if (declaration.kind !== k.VariableDeclaration) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !variable.initializer || !this.isConstName(variable.name)) return undefined;
      return this.calledFunctions(variable.initializer, depth + 1);
    };
    // The `run` of a `useAction(fn)`, kept whole, destructured later or handed back by a hook (one of several, too).
    if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      const actions = this.actionsOf(node);
      if (actions?.length) return actions;
    }
    if (node.kind === k.Identifier) return fromDeclaration(this.declarationOf(node));
    if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return undefined;
    const access = node as Ast.PropertyAccessExpression;
    const target = this.calleeTarget(node, 'literal');
    if (!target) return undefined;
    const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    const named = handle?.resolve();
    if (named && this.isFnNode(named)) return named.body ? [named] : undefined; // a namespace import, a method
    // A property of a constant object literal.
    const object = this.skipOuter(access.expression);
    const declaration = object.kind === k.Identifier ? this.declarationOf(object) : undefined;
    if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    const literal = variable.initializer && this.skipOuter(variable.initializer);
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || literal?.kind !== k.ObjectLiteralExpression) return undefined;
    let value: Ast.Node | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      // A spread after the property may replace it.
      if (property.kind === k.SpreadAssignment) value = undefined;
      else if (this.nameOfProperty((property as Ast.PropertyAssignment).name) === target.text) {
        value = property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : undefined;
      }
    }
    if (!value) return undefined;
    // The property is written somewhere it is visible, on an object that may be this one
    // (see `writtenAfter`): it may hold another function by the call.
    if (declaration.getSourceFile().fileName !== this.file) return undefined;
    const roots = new Set([keyOf(declaration)]);
    // Another `const` made with its own literal holds another object.
    const otherLiteral = (receiver: Ast.Node) => {
      const node = this.skipOuter(receiver);
      const other = node.kind === k.Identifier ? this.declarationOf(node) : undefined;
      if (!other || other.kind !== k.VariableDeclaration || same(other, declaration)) return false;
      const { name, initializer } = other as Ast.VariableDeclaration;
      return this.isConstName(name) && !!initializer && this.skipOuter(initializer).kind === k.ObjectLiteralExpression;
    };
    const written = this.fieldSitesIn(this.scopeNode(declaration)).sites.some((site) =>
      !site.binding && this.overlap(site.names, this.named(target.text)) !== undefined &&
      !(site.receiver && (site.path?.length ? false : otherLiteral(site.receiver))) &&
      !(site.receiver && this.differs(site.receiver, site.path ?? [], { roots, at: site.site })));
    if (written) return undefined;
    return value.kind === k.Identifier ? fromDeclaration(this.declarationOf(value)) : this.calledFunctions(value, depth + 1);
  }

  /** What a call names directly, including through an import. */
  private directCallee(call: Ast.CallExpression | Ast.TaggedTemplateExpression): Ast.Node | undefined {
    const k = this.kind;
    const symbol = this.calleeTarget(this.calleeOf(call), 'literal')?.symbol;
    const declaration = (symbol?.valueDeclaration ?? symbol?.declarations[0])?.resolve();
    if (!declaration) return undefined;
    let target: Ast.Node | undefined = declaration;
    if (declaration.kind === k.VariableDeclaration) {
      const initializer = (declaration as Ast.VariableDeclaration).initializer;
      target = initializer && this.skipOuter(initializer);
    }
    return target;
  }

  /** On the second lookup, index the possible targets once. A module with
   * many queries used to resolve every call again for every function. */
  private consumerCallsFor(fn: FnNode): readonly (Ast.CallExpression | Ast.TaggedTemplateExpression)[] {
    if (this.callsByTarget) return this.callsByTarget.get(keyOf(fn)) ?? [];
    const calls = this.consumerCalls();
    if (!this.calleesFetched) {
      this.calleesFetched = true;
      this.prefetchSymbols(calls.flatMap((call) => {
        const name = this.nameNodeOf(this.calleeOf(call));
        return name ? [name] : [];
      }));
      return calls;
    }
    // A recursive lookup must not see a partial index.
    if (this.callsByTarget === null) return calls;
    this.callsByTarget = null;
    const index = new Map<string, (Ast.CallExpression | Ast.TaggedTemplateExpression)[]>();
    for (const call of calls) {
      const add = (target: Ast.Node | undefined) => {
        if (!target || !this.isFnNode(target)) return;
        const key = keyOf(target);
        const list = index.get(key);
        if (!list) index.set(key, [call]);
        else if (list.at(-1) !== call) list.push(call);
      };
      // Include every way consumerBase can reach a function. It still
      // decides which branch names the call or whether the use is a read.
      if (call.kind === this.kind.CallExpression) add(this.definitionUse(call as Ast.CallExpression)?.fn);
      add(this.directCallee(call));
      for (const target of this.calledFunctions(this.calleeOf(call)) ?? []) add(target);
    }
    this.callsByTarget = index;
    return index.get(keyOf(fn)) ?? [];
  }

  /** The calls of this module that run `fn`, with their consumer base names, in source order. */
  callersOf(fn: FnNode): { base: string; start: number }[] {
    const out: { base: string; start: number }[] = [];
    for (const call of this.consumerCallsFor(fn)) {
      const base = this.consumerBase(call, fn);
      if (base) out.push({ base, start: call.pos });
    }
    return out;
  }

  /** The name of the consumer fragment of a direct call of `fn`:
   * `<Module>_<function>_<callee>`, with an ordinal when the function calls it more
   * than once. Both modules compute the same name in any order. */
  consumerBase(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode): string | undefined {
    // A definition is run by passing it, not by calling it: named after the definition.
    const use = this.isFunctionLiteral(fn) && call.kind === this.kind.CallExpression && this.definitionUse(call as Ast.CallExpression);
    if (use) return use.kind !== 'preload' && use.kind !== 'live' && same(use.fn, fn) ? this.consumerBases().get(`${keyOf(call)}#definition`) : undefined;
    if (!this.callsFunction(call, fn)) return undefined;
    const callee = this.skipOuter(this.calleeOf(call));
    if (callee.kind !== this.kind.ConditionalExpression) return this.consumerBases().get(keyOf(call));
    // A conditional callee: named after the branch that runs it.
    for (const branch of this.branchesOf(callee)) {
      const name = this.branchName(branch);
      if (name !== undefined && this.calledFunctions(branch)?.some((other) => same(other, fn))) return this.consumerBases().get(`${keyOf(call)}#${name}`);
    }
    return undefined;
  }

  /** The branches of nested conditionals, outermost first. */
  private branchesOf(conditional: Ast.Node): Ast.Node[] {
    const node = this.skipOuter(conditional);
    if (node.kind !== this.kind.ConditionalExpression) return [node];
    return [...this.branchesOf((node as Ast.ConditionalExpression).whenTrue), ...this.branchesOf((node as Ast.ConditionalExpression).whenFalse)];
  }

  /** The name a callee is known by: `f` for `f`, `o.f`, `o['f']` or `o[key]` (`const key = 'f'`). */
  protected branchName(node: Ast.Node): string | undefined {
    const k = this.kind;
    const callee = this.skipOuter(node);
    if (callee.kind === k.Identifier) return (callee as Ast.Identifier).text;
    if (callee.kind === k.PropertyAccessExpression) return (callee as Ast.PropertyAccessExpression).name.text;
    if (callee.kind === k.ElementAccessExpression) return this.calleeTarget(callee, 'literal')?.text;
    return undefined;
  }

  /**
   * The calls that may read what a function returns through a consumer fragment, in source order: calls, and tagged
   * templates, whose tag runs its function as a call does (`firstTodo\`1\``, as `firstTodo(strings)`).
   */
  private consumerCalls(): (Ast.CallExpression | Ast.TaggedTemplateExpression)[] {
    const { calls, tags } = this.prepare();
    // (Both are collected in source order: a stable sort by start keeps each one's.)
    return [...calls.filter((call): call is Ast.CallExpression => call.kind === this.kind.CallExpression), ...tags].sort((a, b) => a.pos - b.pos);
  }

  /** The consumer base name of every call in the module that names its callee, computed in one pass. */
  private consumerBases(): ReadonlyMap<string, string> {
    if (this.bases) return this.bases;
    const k = this.kind;
    const bases = new Map<string, string>();
    const ordinals = new Map<string, number>();
    const owners = new Map<string, string | undefined>();
    // The named function a call is in, by the key of the function it is directly in.
    const ownerName = (node: Ast.Node): string | undefined => {
      let parent = node.parent;
      while (parent && !this.isFnNode(parent)) parent = parent.parent;
      if (!parent) return undefined;
      const key = keyOf(parent);
      if (owners.has(key)) return owners.get(key);
      const name = this.functionName(parent) ?? ownerName(parent);
      owners.set(key, name);
      return name;
    };
    const ownerKey = (node: Ast.Node): string => {
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (this.isFnNode(parent) && this.functionName(parent)) return keyOf(parent);
      }
      return '';
    };
    // Calls are collected in source order, so ordinals count the calls before each one.
    for (const call of this.consumerCalls()) {
      const callee = this.skipOuter(this.calleeOf(call));
      const name = (name: string, key: string) => {
        const counter = `${ownerKey(call)}:${name}`;
        const ordinal = (ordinals.get(counter) ?? 0) + 1;
        ordinals.set(counter, ordinal);
        const base = `${this.qualifiedName(ownerName(call))}_${graphqlName(name)}`;
        bases.set(key, ordinal > 1 ? `${base}_${ordinal}` : base);
      };
      if (callee.kind === k.ConditionalExpression) {
        // Each branch runs a function of its own: `(a ? useA : useB)()` reads through both.
        const names = this.branchesOf(callee).map((branch) => this.branchName(branch));
        for (const branch of new Set(names)) if (branch !== undefined) name(branch, `${keyOf(call)}#${branch}`);
        continue;
      }
      const named = this.branchName(callee);
      if (named !== undefined) name(named, keyOf(call));
      // `startQuery(issue, n)`: what it reads is named after the definition, `<Module>_<function>_issue`.
      const use = call.kind === k.CallExpression ? this.definitionUse(call) : undefined;
      const definition = use && use.kind !== 'preload' && use.kind !== 'live' ? this.branchName(use.arg) : undefined;
      if (definition !== undefined) name(definition, `${keyOf(call)}#definition`);
    }
    return (this.bases = bases);
  }

  /** The fragment a direct call reads what `fn` returns at a member path through (`split`: one of several types, see `Returned`). */
  private consumerFragment(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, path: readonly string[], on: string, split?: true): FragmentIR | undefined {
    const base = this.consumerBase(call, fn);
    if (!base) return undefined;
    const name = consumerNameOn(base, path, split && on);
    let fragment = this.fragments.get(name);
    if (fragment && !this.consumers.has(fragment)) {
      this.report('error', codes.duplicateName, call,
        `The fragment for what this call returns is named "${name}", like another fragment of this module. Rename one of the functions.`, { recipe: 'rename' });
      return undefined;
    }
    if (!fragment) {
      fragment = {
        kind: 'fragment',
        name,
        on,
        file: this.file,
        set: createSelectionSet(on),
        arguments: [],
        start: call.getStart(this.sourceFile),
        end: call.end,
        consumer: this.functionName(fn) ?? this.text(this.calleeOf(call)),
      };
      this.fragments.set(name, fragment);
      this.consumers.set(fragment, fragment.consumer!);
      this.callConsumers.add(fragment);
      this.readerStarts.set(fragment, { node: call, context: false });
      this.consumerOrigins.set(fragment, fn.getSourceFile().fileName);
      if (this.isDefinitionCallback(fn)) this.definitionConsumers.add(fragment);
      this.feeds.add(fn.getSourceFile().fileName);
    }
    return fragment;
  }

  /** Every call of a function returning its own query data needs its consumer fragments, read or not. */
  protected ensureConsumers(calls: readonly CallLike[]): void {
    const k = this.kind;
    const candidates = calls.filter((call): call is Ast.CallExpression => call.kind === k.CallExpression && !this.operationsByCall.get(keyOf(call)));
    this.prefetchTypes(candidates);
    for (const call of candidates) {
      const use = this.definitionUse(call);
      if (use) {
        if (use.kind !== 'preload' && use.kind !== 'live' && use.fn) this.visitQueryReturns(this.host.summaryFor(use.fn), [], (path, on, split) => this.consumerFragment(call, use.fn!, path, on, split));
        continue;
      }
      // The types only spare asking for a callee's summary. Of an object (a function made by a factory, say), asking
      // what a function of the project returns costs less than asking what the object's type may hold. A structural
      // return type (`(): { text: string } => todo`) hides the data, not the consumer fragments. (Nor does the runtime's
      // type of an action's `run`, which its callers' consumer fragments are named by.)
      const callees = this.calleesOf(call);
      const { TypeFlags } = this.host.backend.sync;
      const type = this.typeAt(call);
      if (!callees.length && !this.primitiveType(type)) this.checkLooseGetter(call, this.withoutNullish(type));
      const possible = type.flags & (TypeFlags.Object | TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.Any);
      if (!(possible && callees.length && callees.every((fn) => fn.body && !isExternalPath(fn.getSourceFile().fileName))) &&
        !this.carriedAt(call).length && !this.typeHolds(type) && !this.isObjectish(type) &&
        !this.actionsOf(call.expression)?.length) continue;
      let own = false;
      let handed = false;
      for (const fn of callees) {
        const visit = (items: readonly Returned[], path: readonly string[]) => {
          for (const item of items) {
            if (item.kind === 'query') {
              this.consumerFragment(call, fn, path, item.on, item.split);
              own = true;
            } else if (item.kind === 'slot') handed = true;
            else if (item.kind === 'object') for (const [name, nested] of item.members) visit(nested, [...path, name]);
            else if (item.kind === 'function') visit(item.returns, [...path, CALLED]);
          }
        };
        visit(this.host.summaryFor(fn), []);
      }
      // The result's type can hide the data a function returns, including
      // data it got from the caller. Follow how the caller uses that value.
      if ((own || handed) && this.looselyTyped(type)) this.checkLooseUse(call, call, type, own);
    }
    // A tag named where it is used (`firstTodo\`1\``): the functions it runs, as `resolveTagged` follows them.
    for (const tagged of this.prepare().tags) {
      if (this.operationsByCall.get(keyOf(tagged)) || (!this.carriedAt(tagged).length && !this.typeHolds(this.typeAt(tagged)) && !this.isObjectish(this.typeAt(tagged)))) continue;
      const found = this.functionsCalled(tagged.tag);
      if (found.unknown || found.params.length) continue;
      for (const declared of found.fns) {
        const fn = this.implementationOf(declared) ?? declared;
        this.visitQueryReturns(this.host.summaryFor(fn), [], (path, on, split) => this.consumerFragment(tagged, fn, path, on, split));
      }
    }
  }

  /** Every member path of a summary that holds the function's own query data. */
  protected visitQueryReturns(items: readonly Returned[], path: readonly string[], found: (path: readonly string[], on: string, split?: true) => void): void {
    for (const item of items) {
      if (item.kind === 'query') found(path, item.on, item.split);
      else if (item.kind === 'object') for (const [name, nested] of item.members) this.visitQueryReturns(nested, [...path, name], found);
      else if (item.kind === 'function') this.visitQueryReturns(item.returns, [...path, CALLED], found);
    }
  }

  /**
   * Whether a callee may be a function another call returned: that call itself, a
   * binding it initializes (`const add = useAddTodo()`, `const { add } = useActions()`),
   * or a property of one.
   */
  protected isCallResult(callee: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const node = this.skipOuter(callee);
    if (node.kind === k.CallExpression || node.kind === k.AwaitExpression) return true;
    if (node.kind === k.PropertyAccessExpression) return depth < 4 && this.isCallResult((node as Ast.PropertyAccessExpression).expression, depth + 1);
    if (node.kind !== k.Identifier) return false;
    let declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return false;
    while (declaration.kind === k.BindingElement) declaration = declaration.parent.parent;
    if (declaration.kind !== k.VariableDeclaration) return false;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    return !!initializer && depth < 4 && this.isCallResult(initializer, depth + 1);
  }

  /** The project functions a call runs, as `resolveCall` follows them: each branch of a conditional callee, or its signature's. */
  private calleesOf(call: Ast.CallExpression): FnNode[] {
    const callee = this.skipOuter(call.expression);
    if (callee.kind === this.kind.ConditionalExpression) {
      const fns = this.calledFunctions(callee);
      if (fns?.length) return fns;
    }
    // The `run` of a `useAction(fn)`: it runs `fn` (or one of several).
    const actions = this.actionsOf(callee);
    if (actions?.length) return actions;
    // A value of several functions (`const use = flag ? useA : useB`): each, as `resolveCall` follows them.
    const values = this.valueCallees(call);
    if (values) return values.unknown ? [] : values.fns.map((fn) => this.implementationOf(fn) ?? fn);
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (!declaration || isExternalPath(declaration.path)) return [];
    const resolved = declaration.resolve();
    const fn = resolved && this.isFnNode(resolved) ? this.implementationOf(resolved) : undefined;
    return fn ? [fn] : [];
  }

  /** Spreads the consumer fragments of every direct call on what a function returns from its own query. */
  protected spreadConsumers(fn: FnNode): void {
    const own = this.ownReturns.get(keyOf(fn));
    if (!own) return;
    const consumers = this.host.consumersOf(fn);
    for (const { path, targets, site } of own.values()) {
      const start = site.getStart(this.sourceFile);
      // Several types no GraphQL type covers: each spreads the fragment of its type (see `withQueryTypes`).
      const split = !this.ownTypeOf(targets);
      for (const target of targets) {
        // Writes in the function after its query starts, before it returns the data, come before what callers read.
        const writes = consumers.length ? this.writesBefore(site, target.root) : [];
        for (const consumer of consumers) {
          const name = consumerNameOn(consumer.base, path, split && target.set.type);
          const key = `${consumer.file}#${name}`;
          if (!target.set.spreads.has(key)) {
            target.set.spreads.set(key, {
              name, file: consumer.file, cond: null, passed: NOTHING_PASSED, start, end: site.end,
              ...(path.includes(CALLED) ? { optional: true as const } : {}), ...(writes.length ? { writes } : {}),
            });
          }
        }
      }
    }
  }

  /**
   * The name of a library hook that keeps a value across renders (`useState`,
   * `useRef`, `useContext`, a store's hook). Hooks that recompute from the current
   * render's values are not among them.
   */
  protected stateHook(callee: Ast.Node): string | undefined {
    const name = this.hookName(callee);
    if (!name || !/^use[A-Z0-9]/.test(name) || RENDER_HOOKS.has(name)) return undefined;
    return name;
  }

  /**
   * The name a callee is declared with, through imports and re-exports under another
   * name (`useState as state`), namespaces (`R.state`), keys (`R['state']`, `R[key]`)
   * and `const` aliases (see `calleeTarget`).
   */
  protected hookName(callee: Ast.Node): string | undefined {
    const target = this.calleeTarget(callee);
    if (!target) return undefined;
    const name = target.symbol?.name ?? target.text;
    if (RENDER_HOOKS.has(name) && target.symbol && !this.isRenderHook(target.symbol)) return undefined;
    return name;
  }

  /**
   * Whether a function named as a render hook (`RENDER_HOOKS`) is React's or Preact's: every declaration of it is in a
   * `.d.ts` file of one of their packages (`RENDER_HOOK_PACKAGES`, by the name of the package.json above it), or in a
   * `.d.ts` file of the project. A function written with a body is never one, wherever it is and however it is named:
   * its code is followed as any function's (a project `useMemo` that wraps or copies what it is given). A hook of
   * another package by that name is a library's function the compiler does not know. What is left: a `.d.ts` of the
   * project that declares a function by a render hook's name is trusted to be the hook, its code not seen.
   */
  private isRenderHook(symbol: Sync.Symbol): boolean {
    const declarations = symbol.declarations;
    // (A package's file by `isPackagePath`: `isExternalPath` also takes the project's own `.d.ts` files, which here are the project's.)
    return declarations.length > 0 && declarations.every((handle) => /\.d\.[cm]?ts$/.test(handle.path) &&
      (!isPackagePath(handle.path) || RENDER_HOOK_PACKAGES.has(MANIFESTS.nearest(dirname(handle.path))?.name ?? '')));
  }

  /**
   * Whether `name` (the `value` of `count.value`, the `peek` of `count.peek()`) is a member
   * of a `@preact/signals` signal, recognised by the symbol it resolves to: declared by a
   * signal class or interface of a signals module (for a union, by every member).
   */
  protected isSignalMember(name: Ast.Node): boolean {
    const k = this.kind;
    if (name.kind !== k.Identifier) return false;
    const text = (name as Ast.Identifier).text;
    if (text !== 'value' && text !== 'peek') return false;
    const key = keyOf(name);
    const known = this.signalMembers.get(key);
    if (known !== undefined) return known;
    const symbol = this.symbolAt(name);
    const result = !!symbol && symbol.declarations.length > 0 && symbol.declarations.every((handle) => {
      const declaration = handle.resolve();
      const owner = declaration?.parent;
      if (!owner || (owner.kind !== k.ClassDeclaration && owner.kind !== k.InterfaceDeclaration)) return false;
      const ownerName = (owner as Ast.ClassDeclaration).name;
      if (!ownerName || !SIGNAL_TYPES.has(ownerName.text)) return false;
      if (SIGNAL_PATH.test(handle.path)) return true;
      for (let node: Ast.Node | undefined = owner.parent; node; node = node.parent) {
        if (node.kind !== k.ModuleDeclaration) continue;
        const moduleName = (node as Ast.ModuleDeclaration).name;
        return moduleName.kind === k.StringLiteral && SIGNAL_MODULE.test((moduleName as Ast.StringLiteral).text);
      }
      return false;
    });
    this.signalMembers.set(key, result);
    return result;
  }

  /**
   * A read of a signal's current value, `count.value` or `count.peek()`: the signal
   * (`count`), or undefined. Signals are state: what a component reads of them is known
   * when its query starts, and writing them renders it again. The one place that decides
   * what a signal read is.
   */
  signalRead(expression: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let node = this.skipOuter(expression);
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      if (call.arguments.length || call.questionDotToken) return undefined;
      node = this.skipOuter(call.expression);
      if (node.kind !== k.PropertyAccessExpression || (node as Ast.PropertyAccessExpression).name.text !== 'peek') return undefined;
    } else if (node.kind !== k.PropertyAccessExpression || (node as Ast.PropertyAccessExpression).name.text !== 'value') {
      return undefined;
    }
    const access = node as Ast.PropertyAccessExpression;
    return this.isSignalMember(access.name) ? access.expression : undefined;
  }

  /**
   * What a callee names, as every classification of calls sees it (library hooks,
   * project hooks, built-in mutators): the binding or property it reads through dots
   * (`o.f`), literal brackets (`o['f']`), keys the checker knows are one string
   * (`o[key]` with `const key = 'f'`) and `const` aliases (`const f = o.f`), with its
   * symbol through imports, namespaces and re-exports. `receiver` is what a property is
   * read from. Undefined for a callee that names nothing the compiler can tell.
   * Calls of project functions take only `literal` keys and no destructuring: the
   * function's module finds its call sites by syntax (see `Compiler.callsThrough`), and
   * both have to agree.
   */
  protected calleeTarget(callee: Ast.Node, keys: 'literal' | 'typed' = 'typed', depth = 0): CalleeTarget | undefined {
    const k = this.kind;
    const node = this.skipOuter(callee);
    let name: Ast.Node;
    let text: string | undefined;
    let receiver: Ast.Node | undefined;
    let literal = true;
    if (node.kind === k.Identifier) {
      name = node;
      text = (node as Ast.Identifier).text;
    } else if (node.kind === k.PropertyAccessExpression) {
      name = (node as Ast.PropertyAccessExpression).name;
      text = (name as Ast.Identifier).text;
      receiver = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    } else if (node.kind === k.ElementAccessExpression) {
      name = this.skipOuter((node as Ast.ElementAccessExpression).argumentExpression);
      receiver = this.skipOuter((node as Ast.ElementAccessExpression).expression);
      text = this.literalKey(name);
      if (text === undefined && keys === 'typed') {
        literal = false;
        const names = this.computedNames(name);
        text = names?.length === 1 ? names[0] : undefined;
      }
    } else {
      return undefined;
    }
    if (text === undefined) return undefined;
    let symbol = literal ? this.symbolAt(name) : undefined;
    if (!symbol && receiver) symbol = this.facts.propertySymbol(this.typeAt(receiver), text);
    if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
    // `const f = o.f`: what the alias was initialized with.
    const handle = symbol && (symbol.valueDeclaration ?? symbol.declarations[0]);
    const declaration = depth < 4 && handle && !isExternalPath(handle.path) ? handle.resolve() : undefined;
    if (declaration?.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      const initializer = variable.initializer && this.skipOuter(variable.initializer);
      if (initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) &&
          (initializer.kind === k.Identifier || initializer.kind === k.PropertyAccessExpression || initializer.kind === k.ElementAccessExpression)) {
        const aliased = this.calleeTarget(initializer, keys, depth + 1);
        if (aliased) return aliased;
      }
    }
    // `const { later } = R`: the property of what is destructured.
    if (keys === 'typed' && declaration?.kind === k.BindingElement && declaration.parent?.kind === k.ObjectBindingPattern) {
      const element = declaration as Ast.BindingElement;
      const variable = declaration.parent.parent;
      const initializer = variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer;
      const property = this.nameOfProperty(element.propertyName ?? element.name);
      if (initializer && property !== undefined && !element.dotDotDotToken && element.name && this.isConstName(element.name)) {
        const from = this.skipOuter(initializer);
        let held = this.facts.propertySymbol(this.typeAt(from), property);
        if (held && held.flags & this.host.backend.sync.SymbolFlags.Alias) held = this.facts.aliased(held);
        return { name, text: property, receiver: from, symbol: held };
      }
    }
    return { name, text, receiver, symbol };
  }

  /** Why a value that lives across renders is not traced, and what to do instead. */
  /**
   * `const [items, setItems] = useState(...)` where the setter appends to the list
   * (`setItems((previous) => [...previous, ...more])`): pages kept in state.
   */
  protected accumulates(call: Ast.CallExpression): boolean {
    const k = this.kind;
    const declaration = call.parent;
    if (declaration?.kind !== k.VariableDeclaration) return false;
    const pattern = (declaration as Ast.VariableDeclaration).name;
    if (pattern.kind !== k.ArrayBindingPattern) return false;
    const [value, setter] = (pattern as Ast.ArrayBindingPattern).elements;
    if (value?.kind !== k.BindingElement || setter?.kind !== k.BindingElement || !this.isListValue(value)) return false;
    const name = (setter as Ast.BindingElement).name;
    if (name?.kind !== k.Identifier) return false;
    let found = false;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (node.kind === k.CallExpression) {
        const update = node as Ast.CallExpression;
        const fn = update.arguments[0] && this.skipOuter(update.arguments[0]);
        const previous = fn && this.isFunctionLiteral(fn) ? fn.parameters[0]?.name : undefined;
        if (previous?.kind === k.Identifier && this.skipOuter(update.expression).kind === k.Identifier &&
            (this.skipOuter(update.expression) as Ast.Identifier).text === (name as Ast.Identifier).text &&
            same(this.declarationOf(update.expression), setter)) {
          const spreads = (expression: Ast.Node): boolean => {
            const inner = this.skipOuter(expression);
            return inner.kind === k.ArrayLiteralExpression && (inner as Ast.ArrayLiteralExpression).elements.some((element) =>
              element.kind === k.SpreadElement && this.text((element as Ast.SpreadElement).expression) === (previous as Ast.Identifier).text);
          };
          found = this.returnsOf(fn as FnNode).some(spreads);
        }
      }
      node.forEachChild(visit);
    };
    let scope: Ast.Node = call;
    while (scope.parent && !this.isFunctionBoundary(scope)) scope = scope.parent;
    visit(scope);
    return found;
  }

  protected acrossRenders(what: string): string {
    return `${what} keeps its value across renders, so it may hold data of a query that has changed since (context is followed; state and refs are not). ` +
      'Keep the id instead (in state, a ref or a store) and look the object up in the current data, ' +
      'e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow';
  }

  /** What each binding set from its own value holds, once complete. */
  private readonly settledBindings = new Map<string, Value>();

  /**
   * What a binding holds. One set from its own value (`rows = [...rows, todo]`, each `return [...list, todo]` of a
   * `reduce`, `a = b.author.todos[0]` beside `b = a`) is read again on the way: that read gives what the round before
   * found, and all of them are resolved again until a round adds nothing. At most once for each place that sets them, so a
   * walk down a tree (`todo = todo.author.todos[0] ?? todo`) selects as many levels as there are assignments, and one in a
   * loop is an error (see `endlessBinding`). The work grows with the number of assignments: following each from each other
   * one tried every order of them.
   */
  protected resolveDeclaration(declaration: Ast.Node): Value {
    const key = keyOf(declaration);
    if (this.round) return this.resolveInRound(declaration, key, this.round);
    const kept = this.settledBindings.get(key);
    if (kept) return kept;
    const { cycles, heldPartials, anewPartials, resolving } = this;
    const size = (values: ReadonlyMap<string, Value>) => [...values.values()].reduce((sum, value) =>
      sum + dedupeTargets(value.targets).length + (value.members?.size ?? 0) + (value.lazy?.size ?? 0), 0);
    let known = new Map<string, Value>();
    this.inRounds = true;
    // Whatever it is asked from (the first assignment itself, say) is resolved in it like any other part of it: so what it
    // holds does not depend on where it is read first. (Not empty: what a round finds is not kept as complete.)
    this.resolving = new Set(['']);
    try {
      for (let count = 0; ; count++) {
        const round = this.round = { known, found: new Map<string, Value>(), running: new Set<string>(), sources: new Map() };
        const found = this.resolveInRound(declaration, key, round);
        // (Set only from itself: nothing is known of it, where it is read too.)
        const value = found === CYCLE ? EMPTY : found;
        const rounds = [...round.sources.values()].reduce((sum, each) => sum + each.count, 0);
        const endless = count >= rounds && size(round.found) > size(known) ? this.endlessBinding(round) : undefined;
        if (endless && count >= rounds + 2) this.reportEndless(this.text(endless.name), endless.at);
        else if (endless) {
          known = round.found;
          continue;
        }
        if (count < rounds && size(round.found) > size(known)) {
          known = round.found;
          continue;
        }
        // Complete: kept, and so is what is made of it.
        // (Not where it read a state, or a field written anew, still being worked out.)
        if (this.heldPartials === heldPartials && this.anewPartials === anewPartials) {
          this.settledBindings.set(key, value);
          this.cycles = cycles;
        }
        return value;
      }
    } finally {
      this.resolving = resolving;
      this.round = undefined;
      this.inRounds = false;
    }
  }

  private resolveInRound(declaration: Ast.Node, key: string, round: BindingRound): Value {
    const running = round.running.has(key);
    const found = running ? round.known.get(key) ?? CYCLE : round.found.get(key);
    if (found) {
      if (running) round.sources.set(key, { declaration, count: this.sourcesOf(declaration) });
      this.cycles++;
      if (found === CYCLE) this.unknownYet++;
      return found;
    }
    const { cycles, unknownYet } = this;
    round.running.add(key);
    let value = this.declarationValue(declaration);
    round.running.delete(key);
    if (this.unknownYet !== unknownYet && this.saysNothingYet(value)) value = CYCLE;
    // (One that read no binding's own value is complete: what it is made of is kept, see `resolve`.)
    if (this.cycles !== cycles) round.found.set(key, value);
    return value;
  }

  /**
   * Of the bindings a round still added data to, the first that is set again in a loop or by a function that may run again
   * (`while (todo.author.todos[0]) todo = todo.author.todos[0]`), with where: each time it holds data one level further down.
   */
  private endlessBinding(round: BindingRound): { name: Ast.Node; at: Ast.Node } | undefined {
    const k = this.kind;
    const targets = (value: Value | undefined) => (value ? dedupeTargets(value.targets).length : 0);
    /** Whether a node is in a loop or a function inside what `declaration` is declared in. */
    const again = (node: Ast.Node, declaration: Ast.Node): boolean => {
      for (let at = node.parent; at && !(at.pos <= declaration.pos && at.end >= declaration.end); at = at.parent) {
        if (this.isFunctionBoundary(at) || [k.ForStatement, k.ForInStatement, k.ForOfStatement, k.WhileStatement, k.DoStatement].includes(at.kind)) return true;
      }
      // `for (let todo = first; todo; todo = todo.author.todos[0])`
      return declaration.parent?.parent?.kind === k.ForStatement;
    };
    /** `(list, todo) => ...` of a `reduce`: its first parameter is what it returned before. */
    const accumulates = (parameter: Ast.Node): boolean => {
      const fn = parameter.parent!;
      const call = fn.parent?.kind === k.CallExpression ? fn.parent as Ast.CallExpression : undefined;
      return !!call && same((fn as Ast.ArrowFunction).parameters[0], parameter) && same(call.arguments[0], fn) && !!this.calleeMember(call.expression)?.name?.startsWith('reduce');
    };
    const found: { name: Ast.Node; at: Ast.Node }[] = [];
    for (const [key, { declaration }] of round.sources) {
      if (targets(round.found.get(key)) <= targets(round.known.get(key))) continue;
      const name = (declaration as Ast.VariableDeclaration).name;
      if (name.kind !== k.Identifier) continue;
      const written = this.writesOf(name).map((write) => (write.kind === 'element' ? write.source : write.kind === 'member' ? write.at : write.node));
      // (The accumulator of a reduce, and a container filled in place: `stack.push(...todo.author.todos)`.)
      const symbol = written.length ? undefined : this.symbolAt(name);
      const uses = symbol ? this.referencesTo(symbol).flatMap((handle) => handle.resolve() ?? []).filter((use) => !same(use, name)) : written;
      const at = declaration.kind === k.Parameter && accumulates(declaration) ? uses[0] : uses.find((use) => again(use, declaration));
      if (at) found.push({ name, at });
    }
    return found.sort((a, b) => a.at.pos - b.at.pos)[0];
  }

  /** How many places set a binding: its assignments, and for the accumulator of a `reduce` each `return` of the callback. */
  private sourcesOf(declaration: Ast.Node): number {
    const k = this.kind;
    const writes = this.writesOf((declaration as Ast.VariableDeclaration).name).length;
    const fn = declaration.kind === k.Parameter && this.isFunctionLiteral(declaration.parent!) ? declaration.parent as FnNode : undefined;
    return Math.max(1, writes + (fn && same(fn.parameters[0], declaration) ? this.returnsOf(fn).length : 0));
  }

  private declarationValue(declaration: Ast.Node): Value {
    const k = this.kind;
    let value: Value;
    let source: Ast.Node | undefined;
    switch (declaration.kind) {
      case k.VariableDeclaration: {
        const variable = declaration as Ast.VariableDeclaration;
        value = this.resolveVariable(variable);
        source = variable.initializer;
        break;
      }
      case k.BindingElement:
        value = this.resolveBindingElement(declaration as Ast.BindingElement);
        source = (declaration as Ast.BindingElement).name;
        break;
      case k.Parameter:
        value = this.resolveParameter(declaration as Ast.ParameterDeclaration);
        source = declaration;
        break;
      default:
        return EMPTY;
    }
    const name = (declaration as Ast.VariableDeclaration).name;
    if ((declaration.kind === k.VariableDeclaration || declaration.kind === k.BindingElement) && source) value = this.withFills(value, name, source);
    const writes = this.writesOf(name);
    if (!writes.length) return value;
    // Declared without a value and set once (`let box; box = createBox(rows)`): what is put into what it is set to counts,
    // as for one declared with it.
    if (declaration.kind === k.VariableDeclaration && !source && writes.length === 1 && writes[0]!.kind === 'value') {
      return this.withFills(this.withWrites(value, name as Ast.Identifier, writes), name, writes[0]!.node);
    }
    // What the declaration starts out with cannot be traced: neither can the binding. (`null as Todo | null` holds nothing.)
    if (!value.targets.length && !value.param && source && !this.isNullish(source) && !this.isEmptyLiteral(source) && this.carriedAt(source).length) return value;
    return this.withWrites(value, name as Ast.Identifier, writes);
  }
}
