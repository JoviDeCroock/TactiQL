/**
 * Calls of the project's own generic functions with schema data (`pluck(todos, 'text')`): the summary of such a
 * function (see generic-effects.ts) applied to what it is called with.
 */
import type { CallLike, FnNode, Input, SinkContext, Target, Write } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { FILLERS, isExternalPath, ITEM_CALLBACKS } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { checkBody, type Builtin, type Called, type EffectKey, type Effects, type GenericFn, type Unresolved } from '../generic-effects.ts';
import { within } from '../analyze-functions.ts';
import { holderStarts } from '../loose-flows.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { FormValues } from './form-values.ts';

export abstract class GenericCalls extends FormValues {
  private readonly calledFlows = new Map<FnNode, Map<number, { index: number; items: boolean; called: Called } | null>>();
  /** `libraryKeys` (in `Callbacks`): what a call out of sight names of the data at an input, the data as `input.held` gives it. */
  protected abstract libraryKeysOf(input: Input, context: SinkContext): boolean;

  /**
   * A parameter of a function of this module whose schema data the function gets as fragments of its members, by its name
   * (`row` of `row: Pick<Todo, 'text' | 'author'>` or `props: { todo: Todo }`, see `recordSlots`), or a prop taken out
   * of the props object that has them one member down (`{ todo }: { todo: Pick<Todo, 'author'> }`, see `projectedSlots`):
   * those members (`author`, `todo`). Also a member taken out in the body (`const { todo } = props`, `props.todo`). Empty
   * for anything else.
   */
  protected abstract memberSlotsOf(expression: Ast.Node): readonly string[];
  /** Whether a call names the function it runs by that function's own name (`pick(...)` of `function pick`), or a method of it (in `KeyedCallbacks`). */
  protected abstract namesItsFunction(call: Ast.CallExpression, fn: FnNode): boolean;
  /** The names a step of a generic function's read can be at this call (in `GenericSummaries`). */
  protected abstract boundKey(step: EffectKey, call: Ast.CallExpression, fn: FnNode, depth?: number): readonly string[] | undefined;
  /** What a function of this module does with data at parameter `index` of a type parameter (`items` true (in `GenericSummaries`). */
  abstract genericEffects(fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined;
  /** The index of a parameter of `owner` that `node` names, when `owner` never assigns it (in `Sinks`). */
  protected abstract unwrittenParameter(owner: FnNode, node: Ast.Node, rest?: boolean): number | undefined;
  /** The built-in a call runs, on evidence from the standard library's declarations (in `Sinks`). */
  protected abstract builtinCalled(call: Ast.CallExpression | Ast.NewExpression): Builtin | undefined;
  /** Whether an expression is data typed with some of a schema type's fields holding a whole schema object, from a class component's this.props, which the compiler does not trace (in `Sinks`). */
  protected abstract untracedProjection(expression: Ast.Node): boolean;

  /**
   * The functions of the project a call whose callee the checker does not name may run (`flag ? pick : other`), when
   * every one has a body and takes the data at `index` at a position of its type parameters (see `genericFlow`).
   */
  protected genericCallees(call: Ast.CallExpression, index: number): FnNode[] | undefined {
    const found = this.functionsCalled(call.expression);
    if (found.unknown || found.untyped || found.params.length || found.fns.length < 2) return undefined;
    const fns = found.fns.map((fn) => this.implementationOf(fn) ?? fn);
    return fns.every((fn) => !!fn.body && !isExternalPath(fn.getSourceFile().fileName) && !!this.genericFlow(fn, index)) ? fns : undefined;
  }

  /**
   * Where a function of the project takes data at a position of one of its own type parameters: as the value (`row: T`)
   * or as the items of a list (`items: readonly T[]`). Undefined anywhere else, where its parameter's type
   * says what it reads.
   */
  protected genericFlow(fn: FnNode, index: number, rest = false): { index: number; items: boolean } | undefined {
    // (Given to a rest parameter, `...items: T[]`, where `rest`: the list of the arguments from there on.)
    const at = rest ? fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) : -1;
    if (at >= 0 && index >= at) {
      const list = fn.parameters[at]!;
      if (list.name.kind !== this.kind.Identifier || !fn.typeParameters?.length) return undefined;
      const items = this.listItemTypes(this.withoutNullish(this.typeAt(list)));
      const item = items.length === 1 ? this.withoutNullish(items[0]!) : undefined;
      return item?.isTypeParameter() && fn.typeParameters.some((declared) => this.typeAt(declared.name).id === item.id) ? { index: at, items: true } : undefined;
    }
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier || !fn.typeParameters?.length) return undefined;
    const own = (type: Sync.Type) => type.isTypeParameter() && fn.typeParameters!.some((declared) => this.typeAt(declared.name).id === type.id);
    const type = this.withoutNullish(this.typeAt(parameter));
    if (own(type)) return { index, items: false };
    const items = this.facts.isList(type) ? this.listItemTypes(type) : [];
    return items.length === 1 && own(this.withoutNullish(items[0]!)) ? { index, items: true } : undefined;
  }

  /**
   * Where a function of the project takes, at `index`, a function that returns data at a position of one of its own type
   * parameters (`make: () => T`, `() => readonly T[]`, `() => Promise<T>`), or an object with a method that does
   * (`source: { make: () => T }`): the data is what its body gets where it calls that function (`make()`, `await make()`,
   * `source.make()`), walked from there as data given at `x: T` is (see `genericEffects`).
   */
  protected calledFlow(fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
    // It goes by the function's declaration alone, and every call of the function asks (each member of a tuple's or a
    // list's type is fetched to find one that makes the data), so it is asked once per function and position.
    let byIndex = this.calledFlows.get(fn);
    if (!byIndex) this.calledFlows.set(fn, (byIndex = new Map()));
    if (byIndex.has(index)) return byIndex.get(index) ?? undefined;
    const found = this.calledFlowUncached(fn, index);
    byIndex.set(index, found ?? null);
    return found;
  }

  private calledFlowUncached(fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
    const parameter = fn.parameters[index];
    if (!fn.body || !parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier || !fn.typeParameters?.length ||
        isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const own = (type: Sync.Type) => type.isTypeParameter() && fn.typeParameters!.some((declared) => this.typeAt(declared.name).id === type.id);
    const type = this.withoutNullish(this.typeAt(parameter));
    const members = this.facts.callSignaturesOf(type).length ? [undefined] : this.checker.getPropertiesOfType(type).map((property) => property.name);
    for (const member of members) {
      for (const how of ['call', 'await'] as const) {
        const called: Called = member === undefined ? how : `${how}.${member}`;
        const returned = this.calledReturn(parameter, called);
        // What is awaited is what the call returns: a member that is not called with no arguments is awaited by none.
        if (!returned && how === 'call') break;
        if (!returned) continue;
        if (own(returned)) return { index, items: false, called };
        const items = this.facts.isList(returned) ? this.listItemTypes(returned) : [];
        if (items.length === 1 && own(this.withoutNullish(items[0]!))) return { index, items: true, called };
      }
    }
    return undefined;
  }

  /**
   * Where a function of the project takes, at `index`, a promise of data at a position of one of its own type parameters
   * (`x: Promise<T>`, `Promise<readonly T[]>`): the data is what its body gets where it awaits it (`await x`), walked from
   * there as data given at `x: T` is (see `calledStarts`).
   */
  private awaitedFlow(fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
    const parameter = fn.parameters[index];
    if (!fn.body || !parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier || !fn.typeParameters?.length ||
        isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const own = (type: Sync.Type) => type.isTypeParameter() && fn.typeParameters!.some((declared) => this.typeAt(declared.name).id === type.id);
    const held = this.calledReturn(parameter, 'awaited');
    if (!held) return undefined;
    if (own(held)) return { index, items: false, called: 'awaited' };
    const items = this.facts.isList(held) ? this.listItemTypes(held) : [];
    return items.length === 1 && own(this.withoutNullish(items[0]!)) ? { index, items: true, called: 'awaited' } : undefined;
  }

  /**
   * The name of a type parameter of a function of the project, one whose constraint names no field, that the type `at`
   * is built of where the function takes data at `index` (by prop or member `name`) and no walk takes it there: a tuple
   * (`pair: readonly [T, number]`), a Map or Set of T, an object holding one (`{ pair: [T, number] }`). What its body
   * reads of the data there goes by T, which names nothing, so the caller cannot tell what to fetch. Undefined where a
   * walk takes the position (`row: T`, `items: readonly T[]`, `make: () => T`, `x: Promise<T>`, `byId: Record<string,
   * T>`, `{ row: T }`), which decides there, where the constraint names fields (`<T extends { text: string }>`), where the
   * function returns that type parameter (the call's result is followed where it is read), and at `T` itself. Where such a
   * function also puts what it holds somewhere else, that place (see `putAway`).
   */
  protected fieldlessParameterIn(fn: FnNode, at: Sync.Type, index: number, name: string | undefined): { name: string; put?: Unresolved | 'read' } | undefined {
    if (!fn.body || !fn.typeParameters?.length || isExternalPath(fn.getSourceFile().fileName)) return undefined;
    if (name !== undefined ? this.heldFlow(fn, name, index) :
      this.genericFlow(fn, index, true) || this.calledFlow(fn, index) || this.awaitedFlow(fn, index) || this.valuesFlow(fn, index)) return undefined;
    const type = this.withoutNullish(at);
    // (`T` itself, by name or below a member the walks above do not start from: an explicit type argument decides it,
    // `identity<Shelf>({ items })`. A function that hands the data back, `swap(pair)` returning `[B, A]`: what the call
    // returns is followed where it is read, see return-summaries.ts.)
    if (type.isTypeParameter() || this.facts.callSignaturesOf(type).length) return undefined;
    const returned = this.checker.getReturnTypeOfSignature(this.facts.declaredSignature(fn));
    const mentions = (each: Sync.Type, parameter: number, depth: number): boolean =>
      this.typeMentions(each, parameter, 0) ||
      // (A list or type given objects that hold it: `readonly { node: T }[]`, `Connection<{ node: T }>`.)
      (depth < 3 && each.isTypeReference() && this.facts.typeArguments(each).some((item) => mentions(this.withoutNullish(item), parameter, depth + 1))) || (depth < 3 && !!(each.flags & this.host.backend.sync.TypeFlags.Object) && !each.isTypeReference() &&
        !this.facts.callSignaturesOf(each).length &&
        this.checker.getPropertiesOfType(each).some((property) => {
          const member = this.facts.propertyType(each, property.name);
          return !!member && mentions(this.withoutNullish(member), parameter, depth + 1);
        }));
    for (const declared of fn.typeParameters) {
      const parameter = this.typeAt(declared.name);
      if (!mentions(type, parameter.id, 0)) continue;
      const base = this.checker.getBaseConstraintOfType(parameter);
      if (base && this.checker.getPropertiesOfType(base).length) continue;
      if (mentions(this.withoutNullish(returned), parameter.id, 0)) {
        const put = this.putAway(fn, parameter.id);
        if (put) return { name: declared.name.text, put };
        continue;
      }
      return { name: declared.name.text };
    }
    return undefined;
  }

  /**
   * The members of `input` (see `memberSlotsOf`) that a package's code it is handed whole may read below, out of sight:
   * all of them, unless every other argument of the call is a key written out (`get(row, 'text')`, `pick(row, ['text'])`)
   * and none names one of them. Undefined where nothing of it is lost: not such data, not a package's code, a hook or a
   * type guard (which read nothing of it), or keys that name no such member.
   */
  protected memberHandOut(input: Input, node: CallLike): { at: Ast.Node; members: readonly string[] } | undefined {
    const k = this.kind;
    if (input.spread || !this.packageCode(node)) return undefined;
    const found = this.memberSlotsIn(input.expression, 0);
    if (!found) return undefined;
    const members = found.members;
    if (node.kind !== k.CallExpression) return found;
    const call = node as Ast.CallExpression;
    if (this.looseRelations(0).handed(call) === 'quiet') return undefined;
    const keys: string[] = [];
    for (const [at, argument] of call.arguments.entries()) {
      if (at === input.index) continue;
      const value = this.skipOuter(argument);
      const each = value.kind === k.ArrayLiteralExpression ? [...(value as Ast.ArrayLiteralExpression).elements] : [value];
      const written = each.map((element) => this.literalKey(element));
      if (!each.length || written.some((key) => key === undefined)) return found;
      keys.push(...(written as string[]));
    }
    return keys.length && keys.every((key) => !members.includes(key.split('.')[0]!)) ? undefined : found;
  }

  /** `memberSlotsOf` of the expression, or of the first such data an object or a list written there holds (`{ data: [row] }`). */
  private memberSlotsIn(expression: Ast.Node, depth: number): { at: Ast.Node; members: readonly string[] } | undefined {
    const k = this.kind;
    const plain = this.skipOuter(expression);
    if (depth < 4 && plain.kind === k.ObjectLiteralExpression) {
      for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        const found = value && this.memberSlotsIn(value, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    if (depth < 4 && plain.kind === k.ArrayLiteralExpression) {
      for (const element of (plain as Ast.ArrayLiteralExpression).elements) {
        const found = this.memberSlotsIn(element, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    const members = this.memberSlotsOf(plain);
    return members.length ? { at: plain, members } : undefined;
  }

  /** TACTIQL1007 at data whose members have fragments of their own, handed whole to `reader`, out of sight (see `memberHandedOut`). */
  protected reportMemberHandedOut(expression: Ast.Node, members: readonly string[], reader: string): void {
    if (this.reportedKeys.has(keyOf(expression))) return;
    this.reportedKeys.add(keyOf(expression));
    const text = this.shortText(expression);
    const named = members.map((member) => `"${member}"`).join(', ');
    this.report('error', codes.slotNotTraceable, expression,
      `"${text}" is handed whole to ${reader}, which the compiler does not follow, and the function reads the schema data of ${named} in it ` +
        `through ${members.length > 1 ? 'fragments of their own' : 'a fragment of its own'}, so a field ${reader} reads there (a path, a key) is not fetched. ` +
        `Read the fields by member (${text}.${members[0]}...) where the compiler follows each read, hand ${reader} the member itself (${text}.${members[0]}), ` +
          'or hand it only the plain values it uses, not the data.',
      { recipe: 'read-by-member' });
  }

  /**
   * The first use a generic function's walk finds that may reach one of `members` of the data it is given (object fields
   * the caller cannot select into from there): a read whose first step names one or is a key the call gives; a use handed
   * to a call beside keys that name one by a path, or keys the compiler cannot read; any other use the walk leaves.
   * Undefined where every use reads other fields by names written out, which the data's type selects.
   */
  private reachesMembers(walked: Effects, members: readonly string[], call: CallLike, fn: FnNode): Ast.Node | undefined {
    const k = this.kind;
    for (const read of walked.reads) {
      const first = read.path[0];
      // (A key the call gives, `viewOf(todo, 'text')`: the names it can be there.)
      const names = !first ? undefined : 'names' in first ? first.names : call.kind === k.CallExpression ? this.boundKey(first, call as Ast.CallExpression, fn) : undefined;
      if (!names || names.some((name) => members.includes(name))) return read.at;
    }
    for (const each of walked.unresolved) {
      if (each.kind !== 'shape') return each.at;
      let use = each.at;
      while (use.parent && this.isWrapper(use.parent)) use = use.parent;
      const call = use.parent;
      if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((argument) => same(argument, use))) return each.at;
      const keys: string[] = [];
      for (const argument of (call as Ast.CallExpression).arguments) {
        if (same(argument, use)) continue;
        const value = this.skipOuter(argument);
        const written = (value.kind === k.ArrayLiteralExpression ? [...(value as Ast.ArrayLiteralExpression).elements] : [value]).map((element) => this.literalKey(element));
        if (!written.length || written.some((key) => key === undefined)) return each.at;
        keys.push(...(written as string[]));
      }
      if (!keys.length || keys.some((key) => members.includes(key.split('.')[0]!))) return each.at;
    }
    return undefined;
  }

  /** The members of an object type that hold a whole schema object, or a list of them (`author` of `Omit<Todo, 'note'>`). */
  private objectMembersOf(type: Sync.Type): readonly string[] {
    const object = this.withoutNullish(type);
    return this.checker.getPropertiesOfType(object).filter((property) => {
      const member = this.facts.propertyType(object, property.name);
      const held = member && this.withoutNullish(member);
      return !!held && (this.facts.isList(held) ? this.listItemTypes(held) : [held]).some((item) => this.facts.direct(this.withoutNullish(item)).length > 0);
    }).map((property) => property.name);
  }

  /** How a message names what a call or an element runs: `pick`, `<List>`. */
  private genericCalleeName(call: CallLike): string {
    return this.isCallLike(call) ? this.text(call.expression) : `<${this.shortText((call as Ast.JsxOpeningLikeElement).tagName)}>`;
  }

  /**
   * The first place in a function's body that puts a value built of a type parameter where the call's result does not show
   * it: into another parameter (`out.push(edge.node)`, `out.last = edge.node`), into something made outside the function
   * (`seen.set(id, edge.node)`, `last = edge.node`), or into text (`JSON.stringify(connection)`).
   */
  private putAway(fn: FnNode, parameter: number): Unresolved | 'read' | undefined {
    const k = this.kind;
    const holds = (node: Ast.Node) => this.typeMentions(this.withoutNullish(this.typeAt(node)), parameter, 0) || this.mentionsTypeParameter(this.typeAt(node), 0);
    const into = (target: Ast.Node, at: Ast.Node): Unresolved | undefined => {
      let root = this.skipOuter(target);
      while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
      if (root.kind === k.ThisKeyword) return { at, why: 'it stores the data', kind: 'escape', store: 'this' };
      if (root.kind !== k.Identifier) return undefined;
      const declaration = this.declarationOf(root);
      const index = declaration ? fn.parameters.findIndex((each) => same(each, declaration) || within(declaration, each)) : -1;
      if (index >= 0) return { at, why: 'it puts the data into a container it is given', kind: 'escape', parameter: index };
      return declaration && within(declaration, fn) ? undefined : { at, why: 'it stores the data', kind: 'escape', store: (root as Ast.Identifier).text };
    };
    let found: Unresolved | 'read' | undefined;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const member = this.calleeMember(this.skipOuter(call.expression));
        const args = () => call.arguments.some((argument) => holds(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument));
        if (member?.name && FILLERS.has(member.name) && args()) found = into(member.receiver, call);
        else if (member?.name === 'stringify' && this.builtinCalled(call)?.name === 'JSON.stringify' && args()) {
          found = 'read';
        }
      } else if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken && holds((node as Ast.BinaryExpression).right)) {
        found = into((node as Ast.BinaryExpression).left, node);
      }
      if (!found) node.forEachChild(visit);
    };
    fn.body!.forEachChild(visit);
    return found;
  }

  /**
   * Where a component of the project takes, as its prop `name`, data at a position of one of its own type parameters
   * (`{ item: T }`, `{ items: readonly T[] }`), or a function as member `name` of its parameter `index` (`show({ row:
   * todo })` of `({ row }: { row: T })`): what its body reads of that member, walked as data given at `x: T` is.
   */
  protected heldFlow(fn: FnNode, name: string, index = 0): { index: number; items: boolean; called: Called } | undefined {
    const props = fn.parameters[index];
    if (!fn.body || !props || props.dotDotDotToken || !fn.typeParameters?.length || isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const own = (type: Sync.Type) => type.isTypeParameter() && fn.typeParameters!.some((declared) => this.typeAt(declared.name).id === type.id);
    const called: Called = `held.${name}`;
    const held = this.calledReturn(props, called);
    if (!held) return undefined;
    if (own(held)) return { index, items: false, called };
    const items = this.facts.isList(held) ? this.listItemTypes(held) : [];
    return items.length === 1 && own(this.withoutNullish(items[0]!)) ? { index, items: true, called } : undefined;
  }

  /**
   * Where a function of the project takes, at `index`, a record of data at a position of one of its own type parameters
   * (`byId: Record<string, T>`): the data is each value it reads (`byId[id]`, `Object.values(byId)`), walked from there.
   */
  protected valuesFlow(fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
    const parameter = fn.parameters[index];
    if (!fn.body || !parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier || !fn.typeParameters?.length ||
        isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const value = this.calledReturn(parameter, 'values');
    return value?.isTypeParameter() && fn.typeParameters.some((declared) => this.typeAt(declared.name).id === value.id) ? { index, items: false, called: 'values' } : undefined;
  }

  /** How a function is called (see `Called`), and the member of the parameter it is, if one. */
  protected calledParts(called: Called): { how: 'call' | 'await' | 'awaited' | 'values' | 'held'; member: string | undefined } {
    if (called === 'awaited' || called === 'values') return { how: called, member: undefined };
    const dot = called.indexOf('.');
    return dot < 0 ? { how: called as 'call' | 'await', member: undefined } : { how: called.slice(0, dot) as 'call' | 'await' | 'held', member: called.slice(dot + 1) };
  }

  /**
   * What calling a parameter typed as a function of no parameters returns (`make: () => T`: T), or its member's (`source:
   * { make: () => T }`), awaited for `await` (of `() => Promise<T>`, T; undefined where it returns no promise). Undefined
   * for any other parameter.
   */
  protected calledReturn(parameter: Ast.ParameterDeclaration, called: Called): Sync.Type | undefined {
    const { how, member } = this.calledParts(called);
    let type = this.withoutNullish(this.typeAt(parameter));
    // (A promise of the type parameter, by its type argument: the checker awaits `Promise<T>` to `Awaited<T>`, not T.)
    const promised = (promise: Sync.Type) => {
      const name = promise.getSymbol()?.name;
      if (!promise.isTypeReference() || (name !== 'Promise' && name !== 'PromiseLike')) return undefined;
      const [argument] = this.checker.getTypeArguments(promise);
      return argument && this.withoutNullish(argument);
    };
    if (how === 'awaited') return promised(type);
    if (how === 'held') {
      const held = member === undefined ? undefined : this.facts.propertyType(type, member);
      return held && this.withoutNullish(held);
    }
    if (how === 'values') {
      const { IndexKind } = this.host.backend.sync;
      if (this.facts.callSignaturesOf(type).length || this.checker.getPropertiesOfType(type).length) return undefined;
      const value = this.checker.getIndexTypeOfType(type, IndexKind.String);
      return value && this.withoutNullish(value);
    }
    if (member !== undefined) {
      const property = this.checker.getPropertiesOfType(type).find((each) => each.name === member);
      if (!property) return undefined;
      type = this.withoutNullish(this.checker.getTypeOfSymbol(property));
    }
    const signatures = this.facts.callSignaturesOf(type);
    if (signatures.length !== 1 || signatures[0]!.parameters.length) return undefined;
    const returned = this.withoutNullish(this.checker.getReturnTypeOfSignature(signatures[0]!));
    if (how === 'call') return returned;
    return promised(returned);
  }

  /**
   * Where the walk of a function's body from what a function it is given returns starts (see `calledFlow`): each call of the
   * parameter, or of its member, with no arguments (`make()`, `source.make()`), or each await of one (`await make()`). Any
   * other use (handed on, kept, called with arguments or not awaited) lets the data go where the walk does not follow, and is
   * said; a read of another member of the object (`source.id`) is not one.
   */
  protected calledStarts(parameter: Ast.ParameterDeclaration, items: boolean, called: Called): { starts: { node: Ast.Node; role: 'item' | 'list' | 'box' }[]; unfollowed: Unresolved[] } {
    const k = this.kind;
    const { how, member } = this.calledParts(called);
    const starts: { node: Ast.Node; role: 'item' | 'list' | 'box' }[] = [];
    const unfollowed: Unresolved[] = [];
    const role = items ? 'list' : 'item';
    if (how === 'held') {
      // Below a member of the parameter: its reads of that member, the names a pattern binds it to, and the object holding
      // it handed on whole (see loose-flows.ts).
      const fn = parameter.parent as FnNode;
      const found = holderStarts(fn as GenericFn, fn.parameters.indexOf(parameter), [member!], role,
        { kind: this.kind, uses: (name) => this.usesOf(name), isConst: (name) => this.isConstName(name) });
      starts.push(...found.starts);
      if (found.unfollowed) unfollowed.push({ at: found.unfollowed, why: 'it takes apart the object that holds the data where the compiler does not follow it', kind: 'unfollowed' });
      return { starts, unfollowed };
    }
    const outer = (node: Ast.Node): Ast.Node => {
      let at = node;
      while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.NonNullExpression)) at = at.parent;
      return at;
    };
    for (const use of this.usesOf(parameter.name as Ast.Identifier)) {
      if (use === parameter.name) continue;
      let at = outer(use);
      if (how === 'awaited') {
        if (at.parent?.kind === k.AwaitExpression) starts.push({ node: at.parent, role });
        else unfollowed.push({ at: use, why: 'it uses the promise of the data other than by awaiting it where it reads what it holds', kind: 'shape' });
        continue;
      }
      if (how === 'values') {
        const parent = at.parent;
        // `byId[id]`, `byId.first`: one value; `Object.values(byId)`: a list of them; `for (const id in byId)`: its keys only.
        if ((parent?.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, at)) ||
            (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at))) {
          starts.push({ node: parent, role });
        } else if (parent?.kind === k.CallExpression && (parent as Ast.CallExpression).arguments.length === 1 &&
            this.builtinCalled(parent as Ast.CallExpression)?.name === 'Object.values' && !items) {
          starts.push({ node: parent, role: 'list' });
        } else if (!(parent?.kind === k.ForInStatement && same((parent as Ast.ForInStatement).expression, at))) {
          unfollowed.push({ at: use, why: 'it uses the record of the data other than by reading its values', kind: 'shape' });
        }
        continue;
      }
      if (member !== undefined) {
        const access = at.parent?.kind === k.PropertyAccessExpression && (at.parent as Ast.PropertyAccessExpression).expression === at
          ? at.parent as Ast.PropertyAccessExpression : undefined;
        const name = access?.name.kind === k.Identifier ? (access.name as Ast.Identifier).text : undefined;
        if (access && name !== undefined && name !== member && !(this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(access))).length)) continue;
        if (!access || name !== member) {
          unfollowed.push({ at: use, why: 'it uses the object that makes the data other than by calling its method where it reads what it returns', kind: 'shape' });
          continue;
        }
        at = outer(access);
      }
      const call = at.parent?.kind === k.CallExpression && (at.parent as Ast.CallExpression).expression === at && !(at.parent as Ast.CallExpression).arguments.length
        ? at.parent : undefined;
      let made: Ast.Node | undefined = call;
      if (made && how === 'await') {
        let awaited: Ast.Node = made;
        while (awaited.parent?.kind === k.ParenthesizedExpression) awaited = awaited.parent;
        made = awaited.parent?.kind === k.AwaitExpression ? awaited.parent : undefined;
      }
      if (made) starts.push({ node: made, role });
      else unfollowed.push({ at: use, why: 'it uses the function that makes the data other than by calling it where it reads what it returns', kind: 'shape' });
    }
    return { starts, unfollowed };
  }

  /**
   * A function handed to a function of the project where it takes one that makes its data (see `calledFlow`), or an object
   * written out with such a method (`{ make: () => todo }`, also a const of the module that holds one): what each return
   * of the function holds (`jsonOf(() => todo)`) is followed through the body from where it is called, as if handed itself
   * at `x: T` (see `followGeneric`): what the body reads of it is selected, and what it hands whole to code that reads
   * every field, or to a place typed to take anything, is said, at what the function returns.
   */
  protected followCalledGeneric(call: Ast.CallExpression): void {
    const k = this.kind;
    // (Asked of the checker only where an argument may be a function or an object written out with one: a function
    // literal, an object literal, or a name declared as either in the project.)
    const written = (node: Ast.Node): boolean => {
      const value = this.skipOuter(node);
      if (this.isFunctionLiteral(value) || value.kind === k.ObjectLiteralExpression) return true;
      if (value.kind !== k.Identifier) return false;
      const declared = this.declarationOf(value);
      if (declared?.kind === k.FunctionDeclaration) return true;
      const initializer = declared?.kind === k.VariableDeclaration ? (declared as Ast.VariableDeclaration).initializer : undefined;
      return !!initializer && (this.isFunctionLiteral(this.skipOuter(initializer)) || this.skipOuter(initializer).kind === k.ObjectLiteralExpression);
    };
    if (!call.arguments.some(written)) return;
    // (The function the checker resolves the call to, as for what a call returns: a generic one of the project, with its code.)
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (!declaration || isExternalPath(declaration.path)) return;
    const resolved = declaration.resolve();
    const named = resolved && this.isFnNode(resolved) ? this.implementationOf(resolved) ?? resolved : undefined;
    if (!named?.body || !named.typeParameters?.length) return;
    // (A callee that does not name its function, `const run = flag ? jsonOf : keysOf`: every function it may be, each walked.)
    const callees = this.namesItsFunction(call, named) ? [named] : this.followedFunctions(call.expression);
    for (const fn of callees ?? []) if (fn.typeParameters?.length) this.followCalledInto(call, fn);
  }

  /** `followCalledGeneric` for one function the call may run. */
  private followCalledInto(call: Ast.CallExpression, fn: FnNode): void {
    const k = this.kind;
    const functionsOf = (node: Ast.Node): FnNode[] => {
      const value = this.skipOuter(node);
      return this.isFunctionLiteral(value) ? [value as FnNode] : value.kind === k.Identifier ? this.followedFunctions(value) ?? [] : [];
    };
    const objectOf = (node: Ast.Node): Ast.ObjectLiteralExpression | undefined => {
      const value = this.skipOuter(node);
      if (value.kind === k.ObjectLiteralExpression) return value as Ast.ObjectLiteralExpression;
      const declared = value.kind === k.Identifier ? this.declarationOf(value) : undefined;
      const initializer = declared?.kind === k.VariableDeclaration && this.isConstName((declared as Ast.VariableDeclaration).name)
        ? (declared as Ast.VariableDeclaration).initializer : undefined;
      return initializer && this.skipOuter(initializer).kind === k.ObjectLiteralExpression ? this.skipOuter(initializer) as Ast.ObjectLiteralExpression : undefined;
    };
    const leaves = (at: Ast.Node, into: Ast.Node[]): Ast.Node[] => {
      const inner = this.skipOuter(at);
      if (inner.kind === k.ConditionalExpression) {
        leaves((inner as Ast.ConditionalExpression).whenTrue, into);
        leaves((inner as Ast.ConditionalExpression).whenFalse, into);
      } else if (inner.kind === k.BinaryExpression && [k.QuestionQuestionToken, k.BarBarToken].includes((inner as Ast.BinaryExpression).operatorToken.kind)) {
        leaves((inner as Ast.BinaryExpression).left, into);
        leaves((inner as Ast.BinaryExpression).right, into);
      } else into.push(inner);
      return into;
    };
    for (const [index, argument] of call.arguments.entries()) {
      if (argument.kind === k.SpreadElement) break;
      const flow = this.calledFlow(fn, index);
      if (!flow) continue;
      const { member } = this.calledParts(flow.called);
      let fns: FnNode[] = [];
      if (member === undefined) fns = functionsOf(argument);
      else {
        for (const property of objectOf(argument)?.properties ?? []) {
          const key = property.kind === k.SpreadAssignment ? undefined : (property as Ast.PropertyAssignment).name;
          const name = key?.kind === k.Identifier || key?.kind === k.StringLiteral ? (key as Ast.Identifier).text : undefined;
          if (name !== member) continue;
          if (property.kind === k.MethodDeclaration) fns.push(property as unknown as FnNode);
          else if (property.kind === k.PropertyAssignment) fns.push(...functionsOf((property as Ast.PropertyAssignment).initializer));
          else if (property.kind === k.ShorthandPropertyAssignment) fns.push(...functionsOf(key!));
        }
      }
      for (const made of fns) {
        for (const returned of this.returnsOf(made).flatMap((each) => leaves(each, []))) {
          // (Also data whose schema objects have fragments of their own, or a class component's props typed with some of a
          // schema type's fields: what the body hands on of it is said, see `followGeneric`.)
          if (!this.carriedAt(returned).length && !this.memberSlotsOf(returned).length && !this.untracedProjection(returned)) continue;
          this.followGeneric({ index, name: undefined, expression: returned, spread: false }, call, fn, call, flow);
        }
      }
    }
  }

  /**
   * Schema data handed to a function of the project at a position of its type parameters (see `genericFlow`): the fields
   * its body reads of the data, by literal keys and by the keys this call passes for its other parameters (`pluck(todos,
   * 'done')` reads done of each todo; `pluck(todos, 'text')` elsewhere, text there), selected here, also when the result
   * is never used. The body confirms each read (`checkBody`); these are merged with whatever else selects, never in place
   * of it. True when the body's every use of the data is accounted for and nothing of it leaves the function: then nothing
   * else needs to see the data here. A key this call gives that the compiler cannot tell is TACTIQL1013.
   */
  protected followGeneric(input: Input, call: CallLike, fn: FnNode, readAt: Ast.Node = call, given?: { index: number; items: boolean; called?: Called }): boolean {
    const flow: { index: number; items: boolean; called?: Called } | undefined = given ?? this.genericFlow(fn, input.index, true) ?? this.awaitedFlow(fn, input.index);
    if (!flow) return false;
    // Handed by a spread (`pick(...args)`): which key lands at which parameter is not followed, and that is said. (Not a
    // list spread into the rest parameter, `pluck('title', ...rows)` of `...items: T[]`: its items are the rest's.)
    const rest = fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken);
    const args = call.kind === this.kind.CallExpression ? (call as Ast.CallExpression).arguments : [];
    const intoRest = rest >= 0 && input.index >= rest && args.every((arg, at) => arg.kind !== this.kind.SpreadElement || at >= rest);
    if (!intoRest && args.some((arg) => arg.kind === this.kind.SpreadElement)) {
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${this.genericCalleeName(call)}" is given "${this.text(input.expression)}" in a spread, and the compiler does not follow which key each of its ` +
          'parameters gets from one, so what it reads of the data is not fetched. Pass the arguments one by one.',
        { recipe: 'type-with-fields' });
      return true;
    }
    const called = flow.called;
    const walked = fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, flow.index, flow.items, 0, called) : this.host.genericEffectsFor(fn, flow.index, flow.items, 0, called);
    if (!walked) return false;
    const value = this.resolve(input.expression);
    const targets = value.targets;
    const typenames = this.carriedAt(input.expression);
    // Data the compiler cannot trace to a query (`this.props.todo` of a class component): what the body does with it is
    // read where the compiler cannot add it, said as the read itself is (TACTIQL1001 with the reason), where the body uses it.
    // (Also such data typed with some of a schema type's fields, `Omit<Todo, 'note'>`, see `untracedProjection`, where a use
    // may reach one of its object fields: the others the type names are selected where the data is passed.)
    if (!targets.length && (typenames.length ? (value.why || this.keptHolderOf(input.expression)?.kind === 'class') && (walked.reads.length || walked.unresolved.length)
      : this.untracedProjection(input.expression) && !!this.reachesMembers(walked, this.objectMembersOf(this.typeAt(input.expression)), call, fn))) {
      this.untraceable(input.expression, value.why);
      return true;
    }
    // Data whose schema objects the caller gets as fragments of its members (`todo` of `{ todo }: { todo: Pick<Todo, 'text' |
    // 'author'> }`, see `memberSlotsOf`), where the body hands it on out of sight (`get(row, 'author.name')`): what is read
    // there below a member is in no fragment, so that is said, as where the caller hands it to the package itself.
    if (!targets.length) {
      const members = this.memberSlotsOf(input.expression);
      const first = members.length ? this.reachesMembers(walked, members, call, fn) : undefined;
      if (first) {
        this.reportMemberHandedOut(input.expression, members, `"${this.genericCalleeName(call)}" ("${this.shortText(first)}", ` +
          `${first.getSourceFile().fileName === this.file ? `line ${this.lineOf(first)}` : this.host.position(first)})`);
        return true;
      }
    }
    if (!targets.length || !typenames.length) return false;
    const { effects, said } = this.unfollowedByType(walked, input, call, fn, flow, targets, typenames);
    const callee = this.genericCalleeName(call);
    const paths: string[][] = [];
    // Reads whose every step is a name written in the body (`x.author`): the analysis before this one follows them.
    const named = new Set<string[]>();
    // (Per path, the names a step's key could be where the call gives it a union of several, `key: keyof Todo`.)
    const unions = new Map<string[], (readonly string[] | undefined)[]>();
    for (const read of effects.reads) {
      let each: string[][] = [[]];
      const wide: (readonly string[] | undefined)[] = [];
      for (const step of read.path) {
        const names = call.kind === this.kind.CallExpression ? this.boundKey(step, call as Ast.CallExpression, fn) : 'names' in step ? step.names : undefined;
        if (!names) {
          this.report('error', codes.computedKey, input.expression,
            `Cannot tell which field "${callee}" reads on "${this.text(input.expression)}". Pass a literal field name or a union of field names, or pass an object with the fields it needs.`,
            { recipe: 'type-key' });
          return true;
        }
        each = each.flatMap((path) => names.map((name) => [...path, name]));
        wide.push(!('names' in step) && names.length > 1 ? names : undefined);
        if (each.length > 64) return false;
      }
      paths.push(...each);
      if (wide.some(Boolean)) for (const path of each) unions.set(path, wide);
      if (read.path.every((step) => 'names' in step)) for (const path of each) named.add(path);
    }
    // Each read by a key the call gives ends at a field that takes no arguments and holds no object: what the body does
    // with an object it reads by key is not followed further, so that is said (as for `selectIndexedParameter`). A read by
    // names written in the body that ends at an object (`const author = x.author; author?.name`) is left with the rest
    // of the data's uses to the analysis that follows them, as before generic helpers were followed.
    let leave = false;
    const selected: string[][] = [];
    for (const path of paths) {
      let types: readonly string[] = typenames;
      let ok = true;
      for (const [at, name] of path.entries()) {
        if (name === '__typename') break;
        const fields = types.map((type) => this.schema.field(type, name));
        const last = at === path.length - 1;
        if (fields.some((field) => !field || field.args.length > 0) || (last && fields.some((field) => this.schema.compositeFieldType(field!)))) {
          if (named.has(path)) {
            leave = true;
            ok = false;
            break;
          }
          // (A key the call gives as a union, of which this name is one: the key the compiler cannot tell, said with the union.)
          const union = unions.get(path)?.[at];
          if (union) {
            this.report('error', codes.computedKey, input.expression,
              `Cannot tell which field "${callee}" reads on "${this.text(input.expression)}": the key it is given can be any of ${union.map((each) => `"${each}"`).join(', ')}, ` +
                `and "${name}" is not a field it can read by key (it holds an object or takes arguments). Pass a literal field name or a union of the scalar fields it reads.`,
              { recipe: 'type-key' });
            return true;
          }
          this.report('error', codes.slotNotTraceable, input.expression,
            `"${callee}" reads "${path.slice(0, at + 1).join('.')}" by key. Pass a scalar field that takes no arguments, or read the field and the data it needs before passing it.`,
            { recipe: 'type-with-fields' });
          return true;
        }
        const composite = this.schema.compositeFieldType(fields[0]!);
        if (!composite) break;
        types = this.schema.possibleTypes(composite);
      }
      if (ok) selected.push(path);
    }
    // (Recorded as reads at the call: the argument is often a read of its own, `startQuery().todos(...)`, whose field is another.)
    for (const path of selected) this.selectPath(targets, typenames, path, input.expression, callee, readAt);
    // Where the body lets the data go out of the call's sight, or reads it by a key it makes: said here, once each.
    const escapes = effects.unresolved.filter((each) => each.kind === 'escape');
    for (const escape of escapes) this.reportEscape(escape, input, call, fn);
    const key = effects.unresolved.find((each) => each.kind === 'key');
    if (key) {
      const where = key.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(key.at)}` : this.host.position(key.at);
      this.report('error', codes.computedKey, input.expression,
        `Cannot tell which field "${callee}" reads on "${this.text(input.expression)}": ${key.why} ("${this.shortText(key.at)}", ${where}). ` +
        'Read each item with the key parameter itself, or with a literal field name.',
        { recipe: 'index-with-parameter' });
    }
    // Handed whole to code that reads or lists every field (TACTIQL1351, as `JSON.stringify(todo)` is), or to a use the
    // walk cannot follow and the rest of the analysis does not see either (a function that calls this one back).
    const whole = effects.unresolved.find((each) => each.kind === 'whole');
    if (whole) {
      const where = whole.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(whole.at)}` : this.host.position(whole.at);
      this.report('error', codes.wholeRead, input.expression,
        `"${this.text(input.expression)}" is ${typenames.join(' | ')} data that "${callee}" hands whole to ${whole.reader} ("${this.shortText(whole.at)}", ${where}), ` +
          `which ${whole.lists ? 'lists' : 'reads'} every field the object has. The query selects the fields code reads by name, and "every field" is no ` +
          `selection, so it would get only what other code happens to read. Name the fields in "${callee}", or pass it an object of the fields it needs.`,
        { recipe: whole.lists ? 'read-fields-by-name' : 'name-the-fields' });
    }
    // Handed to a place typed to take anything: TACTIQL1352, as plain code says it (see `libraryReadsAnything`).
    const loose = effects.unresolved.find((each) => each.kind === 'loose');
    if (loose) {
      this.report('error', codes.libraryAny, input.expression,
        `"${this.text(input.expression)}" is ${typenames.join(' | ')} data that "${callee}" hands to "${loose.reader}" as ${loose.place}, typed ${loose.typed}, ` +
          'which lets it read any field, and the compiler cannot see which it reads: only the fields the code names are fetched, so a field it reads ' +
          `would be missing at run time. Hand "${callee}" the fields it needs as a plain object, or have it hand them to "${loose.reader}".`,
        { recipe: 'hand-the-fields' });
    }
    // (Of an item typed by a constraint that names fields, in a function with no key parameter, every field code can read
    // without a cast is one the constraint names, which the analysis that follows the rest of the uses selects.)
    const unfollowed = effects.unresolved.find((each) => each.kind === 'unfollowed');
    if (unfollowed && this.constraintSelects(fn, flow.index, flow.items)) leave = true;
    else if (unfollowed) {
      const where = unfollowed.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(unfollowed.at)}` : this.host.position(unfollowed.at);
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${callee}" ${unfollowed.why.replace(/^it /, '')} ("${this.shortText(unfollowed.at)}", ${where}), and the compiler does not follow the data there, so what is read of ` +
          `"${this.text(input.expression)}" there is not fetched. Read the fields before the call, or have one function read them.`,
        { recipe: 'type-with-fields' });
    }
    if (said || escapes.length || key || whole || loose || (unfollowed && !leave)) return true;
    return !leave && !effects.unresolved.length && !effects.transfers.length;
  }

  /**
   * The uses a walk of a generic function leaves to the rest of the analysis (`Unresolved` of kind `shape`), which sees
   * there only the declared type, `T`: what a place typed by a type parameter reads cannot be selected from its type, so
   * each is decided here by where the data came from, the caller's. Handed to code out of sight (a package's function,
   * a function declared without a body): one that only keeps or compares it says nothing (`useState`, a type guard);
   * one that names keys of its type parameter in the same call (`get(x, 'author.name')`, `pick(x, ['text'])`) selects
   * them on the caller's data as `libraryKeys` does for the data itself (only in this module, whose nodes it reports at);
   * any other may read any field, TACTIQL1352. Any other use stays with the rest of the analysis, which follows it
   * where the data goes on (a function of the language, what the function returns, a callback's result). The effects
   * without the uses decided here, and whether anything was said.
   */
  private unfollowedByType(effects: Effects, input: Input, call: CallLike, fn: FnNode, flow: { index: number; items: boolean; called?: Called },
    targets: readonly Target[], typenames: readonly string[]): { effects: Effects; said: boolean } {
    const k = this.kind;
    const shapes = effects.unresolved.filter((each) => each.kind === 'shape');
    if (!shapes.length) return { effects, said: false };
    const callee = this.genericCalleeName(call);
    const data = this.text(input.expression);
    const where = (at: Ast.Node) => at.getSourceFile().fileName === this.file ? `line ${this.lineOf(at)}` : this.host.position(at);
    const decided = new Set<Unresolved>();
    let said = false;
    const handed = this.looseRelations(0).handed;
    for (const shape of shapes) {
      let use = shape.at;
      while (use.parent && this.isWrapper(use.parent)) use = use.parent;
      const inner = use.parent;
      if (!inner || (inner.kind !== k.CallExpression && inner.kind !== k.NewExpression)) continue;
      const index = ((inner as Ast.CallExpression).arguments ?? []).findIndex((argument) => same(argument, use));
      if (index < 0) continue;
      // (A package's function, or one the project declares without a body, `declare function send(value: unknown): void`.)
      const name = this.skipOuter((inner as Ast.CallExpression).expression);
      const declared = name.kind === k.Identifier ? this.declarationOf(name) : undefined;
      const outOfSight = this.packageCode(inner as CallLike) || (declared?.kind === k.FunctionDeclaration && !(declared as Ast.FunctionDeclaration).body);
      if (!outOfSight) continue;
      const how = handed(inner as Ast.CallExpression);
      decided.add(shape);
      if (how === 'quiet') continue;
      // The item itself, in this module: what the call names of it, on the caller's data.
      if (inner.kind === k.CallExpression && same(this.skipOuter(use), shape.at) && use.getSourceFile().fileName === this.file) {
        const given = this.typeAt(input.expression);
        const list = this.facts.isList(this.withoutNullish(this.typeAt(use)));
        const type = flow.items && !list ? this.listItem(this.withoutNullish(given)) ?? given : given;
        const held = { index, name: undefined, expression: use, spread: false, held: { targets, type, text: this.shortText(use) } } as Input;
        const context = { node: inner as CallLike, fn: undefined, entry: undefined };
        if (this.libraryKeysOf(held, context)) {
          said = true;
          continue;
        }
      }
      const reader = how ?? `"${this.shortText((inner as Ast.CallExpression).expression)}"`;
      this.report('error', codes.libraryAny, input.expression,
        `"${data}" is ${typenames.join(' | ')} data that "${callee}" hands to ${reader} ("${this.shortText(shape.at)}", ${where(shape.at)}), code out of ` +
          'sight that may read any field of it, and the compiler cannot see which: only the fields the code names are fetched, so a field it reads ' +
          `would be missing at run time. Hand "${callee}" the fields it needs as a plain object, or read them before the call.`,
        { recipe: 'hand-the-fields' });
      said = true;
    }
    return { effects: decided.size ? { ...effects, unresolved: effects.unresolved.filter((each) => !decided.has(each)) } : effects, said };
  }

  /**
   * Whether the function a call passes at `index` reads nothing it is given: none is passed (an optional callback, `empty?:
   * (items: readonly T[]) => void`), or one written there that takes no parameter (`() => 'none'`).
   */
  private readsNone(call: CallLike, index: number, given: Ast.Node | undefined, parameter: Ast.ParameterDeclaration | undefined): boolean {
    const k = this.kind;
    if (call.kind !== k.CallExpression || (call as Ast.CallExpression).arguments.slice(0, index + 1).some((argument) => argument.kind === k.SpreadElement)) return false;
    if (!given) return !!parameter && !parameter.initializer && !parameter.dotDotDotToken;
    const inner = this.skipOuter(given);
    if (inner.kind === k.NullKeyword || (inner.kind === k.Identifier && (inner as Ast.Identifier).text === 'undefined')) return true;
    return inner.kind === k.ArrowFunction && !(inner as Ast.ArrowFunction).parameters.length;
  }

  /**
   * Data a generic function of the project lets out of the call's sight (`Unresolved` of kind `escape`), as TACTIQL1007:
   * stored outside the function, said at the store when it is in this module; put into a container or handed to a
   * function the caller passes, said at the call, naming what it passes there.
   */
  protected reportEscape(escape: Unresolved, input: Input, call: CallLike, fn: FnNode): void {
    const callee = this.genericCalleeName(call);
    const data = this.text(input.expression);
    if (escape.parameter !== undefined) {
      const given = call.kind === this.kind.CallExpression ? (call as Ast.CallExpression).arguments[escape.parameter] : undefined;
      const parameter = fn.parameters[escape.parameter];
      if (escape.handed && this.readsNone(call, escape.parameter, given, parameter)) return;
      const passed = given ? this.text(given) : parameter?.initializer ? this.shortText(parameter.initializer) : 'nothing';
      const name = parameter ? this.shortText(parameter.name) : `#${escape.parameter + 1}`;
      if (escape.handed) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${callee}" hands "${data}" to "${passed}", the function this call passes for "${name}", whose parameter is not typed with the ` +
          'type parameter, so the compiler does not follow the data into it and what it reads is not fetched. Type that parameter with the ' +
          'type parameter (`(item: T) => void`), or read the fields before the call.',
          { recipe: 'callback-of-type-parameter' });
        return;
      }
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${callee}" puts "${data}" into "${passed}", the container this call passes for "${name}", so what reads it there is not fetched. ` +
        `Return it from "${callee}" and keep it where the call's result goes, or read the fields before the call.`,
        { recipe: 'keep-in-caller' });
      return;
    }
    const store = escape.store ?? 'a value outside the function';
    const here = escape.at.getSourceFile().fileName === this.file;
    if (store === 'this') {
      this.report('error', codes.slotNotTraceable, here ? escape.at : input.expression,
        `"${callee}" stores the data it is given ${here ? '' : `(${this.host.position(escape.at)}) `}in "this", the object it is called on or the "this" a ` +
          'callback is given, so what reads it there is not fetched for the data a call passes. ' +
          `Return it from "${callee}" and keep it where the call's result goes, or read the fields before the call.`,
        { recipe: 'keep-in-caller' });
      return;
    }
    this.report('error', codes.slotNotTraceable, here ? escape.at : input.expression,
      `"${callee}" ${here ? 'stores the data it is given' : `stores "${data}" (${this.host.position(escape.at)})`} in "${store}", which is declared ` +
      'outside the function, so what reads it there is not fetched for the data a call passes. ' +
      `Return it from "${callee}" and keep it where the call's result goes (a state or a const of the component), or read the fields before the call.`,
      { recipe: 'keep-in-caller' });
  }

  /**
   * Whether the items a generic function takes at `index` are typed by a type parameter whose constraint names fields
   * (`T extends { text: string }`), in a function that names no key of a type (`K extends keyof T`, `key: keyof T`): then
   * every field its body can read of an item without a cast is one the constraint names.
   */
  private constraintSelects(fn: FnNode, index: number, items: boolean): boolean {
    const k = this.kind;
    const keyed = (node: Ast.Node | undefined): boolean => {
      if (!node) return false;
      if (node.kind === k.TypeOperator && (node as Ast.TypeOperatorNode).operator === k.KeyOfKeyword) return true;
      let found = false;
      node.forEachChild((child) => {
        found ||= keyed(child);
      });
      return found;
    };
    if (fn.typeParameters?.some((declared) => keyed(declared.constraint)) || fn.parameters.some((parameter) => keyed(parameter.type))) return false;
    const given = fn.parameters[index] ? this.withoutNullish(this.typeAt(fn.parameters[index]!)) : undefined;
    const item = given && (items ? this.listItemTypes(given)[0] : given);
    if (!item || !this.withoutNullish(item).isTypeParameter()) return false;
    const base = this.checker.getBaseConstraintOfType(this.withoutNullish(item));
    return !!base && this.checker.getPropertiesOfType(base).length > 0;
  }

  /**
   * The keys a name stands for that an item callback of a list of keys takes first (`keys.map((key) => row[key])`), the
   * list a parameter of `fn` it never assigns: each key the call gives there (see `listedKeys`).
   */
  protected eachKeyOf(key: Ast.Node, fn: FnNode, call: Ast.CallExpression): readonly string[] | undefined {
    const name = this.skipOuter(key);
    if (name.kind !== this.kind.Identifier) return undefined;
    // (The nearest function around it that takes that name first, by the uses of its name.)
    let callback: FnNode | undefined;
    for (let up: Ast.Node | undefined = name.parent; up && !same(up, fn); up = up.parent) {
      if (up.kind !== this.kind.ArrowFunction && up.kind !== this.kind.FunctionExpression) continue;
      const first = (up as FnNode).parameters[0];
      if (first?.name.kind !== this.kind.Identifier || (first.name as Ast.Identifier).text !== (name as Ast.Identifier).text) continue;
      callback = up as FnNode;
      break;
    }
    const declared = callback?.parameters[0];
    if (!declared || !this.usesOf(declared.name as Ast.Identifier).some((use) => same(use, name))) return undefined;
    const writes: Write[] = [];
    for (const use of this.usesOf(declared.name as Ast.Identifier)) this.classifyWrite(use, writes);
    if (writes.length) return undefined;
    const outer = callback!.parent;
    if (outer?.kind !== this.kind.CallExpression || (outer as Ast.CallExpression).arguments[0] !== callback) return undefined;
    const builtin = this.builtinCalled(outer as Ast.CallExpression);
    if (!builtin?.receiver || !ITEM_CALLBACKS.has(builtin.name)) return undefined;
    const index = this.unwrittenParameter(fn, builtin.receiver, true);
    return index === undefined ? undefined : this.listedKeys(call, fn, index);
  }

  /**
   * The keys a call gives a parameter that is a list of keys: each argument from there on, for a rest parameter
   * (`pick(xs, 'text', 'done')`), or the literal items of the list it passes (`pick(row, ['text', 'done'])`).
   */
  protected listedKeys(call: Ast.CallExpression, fn: FnNode, index: number): readonly string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const literals = (type: Sync.Type): string[] | undefined => {
      const names: string[] = [];
      for (const member of type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]) {
        if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
        else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
        else return undefined;
      }
      return names;
    };
    if (fn.parameters[index]?.dotDotDotToken) {
      const names: string[] = [];
      for (const given of call.arguments.slice(index)) {
        const each = given.kind === this.kind.SpreadElement ? undefined : this.computedNames(given);
        if (!each) return undefined;
        names.push(...each);
      }
      return names;
    }
    const given = call.arguments[index];
    if (!given || given.kind === this.kind.SpreadElement) return undefined;
    const literal = this.skipOuter(given);
    if (literal.kind === this.kind.ArrayLiteralExpression) {
      const names: string[] = [];
      for (const element of (literal as Ast.ArrayLiteralExpression).elements) {
        const each = element.kind === this.kind.SpreadElement ? undefined : this.computedNames(element);
        if (!each) return undefined;
        names.push(...each);
      }
      return names;
    }
    const items = this.listItemTypes(this.withoutNullish(this.typeAt(this.skipOuter(given))));
    return items.length === 1 ? literals(items[0]!) : undefined;
  }
}
