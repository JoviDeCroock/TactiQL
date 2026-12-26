/**
 * Schema data at a place typed by some of its fields (`account: { slug?: string; name?: string }`), handed on to a place
 * whose type names more of them as optional members (`image(account)` of `{ slug?: string; imageUrl?: string }`).
 * TypeScript takes the call, and what `image` reads of `imageUrl` is a read of the data, while the first type does not
 * name it. So the type data is handed to is not all that is read of it: the types that place hands its values on to count
 * too, through each function of the project they reach.
 *
 * The walk goes by types, not by names: every value of the first type (or a type below it) in the functions reached
 * counts, whatever it is called there (a const, a pattern, a spread, an item a callback is given). A value of that type
 * that is not the data selects a field nothing reads, which costs a field; one missed would cost the data.
 *
 * Data also leaves a function without being handed to one: returned (`function useKnown(): Known`), or kept in a value of
 * the module (a context, a store, an object). It is then handed on by the functions that call the first, or name the second.
 *
 * And a value of the type may be let out of all types (`(account as any).isPrivate`): what is read of it there is walked by
 * name, as data at a place typed `unknown` is (see `LetOut`).
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { callbacksIn } from '../callbacks/bound-callbacks.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { functionsCalled } from '../callbacks/function-values.ts';
import { isExternalPath } from '../builtins.ts';
import { isFnNode, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, prefetchTypes, rootOf, typeAt } from '../checker-access.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { looselyTyped } from '../packages/loose-places.ts';
import { tagComponent } from '../spreads/returned-items.ts';
import type { Effects } from '../generic-effects.ts';
import { looseUseOf } from '../packages/loose-uses.ts';

/** A value in a function's body handed to a place with a type of its own. */
export interface HandedOn {
  /** The type of the value. */
  readonly from: Sync.Type;
  /** The type of the place, asked only of values that can hold the data. */
  to(): Sync.Type | undefined;
  /**
   * More the value is read as: what the function handed it declares, where the checker says of the place only what it is
   * given (`<T extends Pictured>(account: T)`), and for a name typed loosely, its type at each read (`isPictured(account) &&
   * account.imageUrl`).
   */
  also(): readonly Sync.Type[];
  /** What of the value `also` is about, where not the value: its items (`image.apply(null, accounts)`), or a member of it (`'imageUrl' in options.account`). */
  readonly part: Part | undefined;
  /** The functions of the project the place is in, or the value is. */
  into(): readonly FnNode[];
  /** What keeps the value for other functions, where the place is in none (see `keptIn`). */
  kept(): Ast.Node | undefined;
  /** Whether it is what the function itself returns. */
  readonly returned: boolean;
  /** The names written after it where it is spread (`{ ...plain(todo), author }`): the place has those from there. */
  readonly over: ReadonlySet<string>;
  /** Where the function gives the value a type that says nothing of its fields (`account as any`, `as Record<string, unknown>`): what it does with the data at `path` in it. */
  readonly out: ((path: readonly string[], items: boolean) => LetOut) | undefined;
}

/** What a function does with a value of the data it lets out of its type. */
export interface LetOut {
  readonly fn: FnNode;
  readonly effects: Effects;
}

/** Where a value may be let out of its type: in the function itself, or by a function of the project it is handed to; or read by a key that is cast. */
type Untyped = 'here' | 'handed' | 'key';

type Part = 'items' | { readonly member: string };

/** A type values are handed on to, and the names of it that are written there over what they hold (see `HandedOn.over`). */
export interface WiderType {
  readonly type: Sync.Type;
  readonly over: ReadonlySet<string>;
}

/** By the id of a type, the types its values are handed on to that name more fields of the schema (see `widenedTypes`). */
export interface Widened {
  readonly types: ReadonlyMap<number, readonly WiderType[]>;
  /** By the same ids, where their values are let out of their type. */
  readonly out: ReadonlyMap<number, readonly LetOut[]>;
  /** The functions (`keyOf`) that others hand such a value on to: not only the call that hands the data over runs them. */
  readonly handed: ReadonlySet<string>;
}

/** The language's functions that read a field of their first argument by the key they are given, whatever its type names. */
const READ_BY_KEY = new Set(['Reflect.get', 'Object.hasOwn']);

const NONE_OVER: ReadonlySet<string> = new Set();

/** How far below a value its members are compared with those of the place (`{ page: { account } }`). */
const DEPTH = 4;

/** The values handed on in the body of a function of this module, whose types the checker is asked in one request. */
export function handedOn(mod: ModuleAnalysis, fn: FnNode): readonly HandedOn[] {
  const id = keyOf(fn);
  const known = mod.handedOnIn.get(id);
  if (known) return known;
  const k = mod.kind;
  const found: { value: Ast.Node; to: () => Sync.Type | undefined; into: () => readonly FnNode[]; kept: () => Ast.Node | undefined; returned: boolean; also: () => readonly Sync.Type[]; part: Part | undefined; untyped?: Untyped | undefined; over?: ReadonlySet<string> }[] = [];
  const none = (): readonly FnNode[] => [];
  const nothing = (): readonly Sync.Type[] => [];
  const contextual = (node: Ast.Node) => () => mod.checker.getContextualType(node as Ast.Expression);
  const add = (value: Ast.Node | undefined, to?: () => Sync.Type | undefined, into = none, returned = false, also = nothing, part?: Part, untyped?: Untyped, over = NONE_OVER) => {
    if (!value) return;
    const plain = skipOuter(mod, value);
    if (NOTHING_HELD.some((kind) => plain.kind === k[kind])) return;
    // A function handed on (`accounts.map(image)`) is run with what the place gives it.
    const functions = isFnNode(mod, plain) ? none : () => callbacksIn(mod, plain).fns;
    found.push({
      value,
      to: to ?? contextual(value),
      into: () => [...into(), ...(mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, value))).length ? functions() : [])],
      kept: () => (into().length ? undefined : keptIn(mod, value)),
      returned,
      also,
      part,
      untyped,
      over,
    });
    // `{ ...account }` made for the place: the spread hands its members on.
    if (plain.kind === k.ObjectLiteralExpression) {
      const { properties } = plain as Ast.ObjectLiteralExpression;
      properties.forEach((property, index) => {
        if (property.kind !== k.SpreadAssignment) return;
        const after = new Set([...over, ...namesAfter(properties, index)]);
        add((property as Ast.SpreadAssignment).expression, to ?? contextual(value), into, false, also, undefined, undefined, after);
      });
    }
  };
  /** The names given by name after a spread. */
  const namesAfter = (properties: readonly Ast.Node[], index: number): string[] => properties.slice(index + 1).flatMap((property) => {
    const { name } = property as Ast.PropertyAssignment;
    return name && (name.kind === k.Identifier || name.kind === k.StringLiteral) ? [(name as Ast.Identifier).text] : [];
  });
  /** What a function declares for an argument (all its parameters, without an index), by its own type: a type parameter where it has one. */
  const declared = (callee: Ast.Node, index?: number): Sync.Type[] =>
    mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, callee))).flatMap((signature) =>
      signature.parameters.flatMap((_, at) => (index === undefined || at === index ? [mod.facts.parameterType(signature, at)] : [])));
  /** `declared`, where the place the checker gives says no more than the value (a type parameter filled in with it). */
  const generic = (value: Ast.Node, types: () => Sync.Type[]) => () => {
    const to = contextual(value)();
    // (An object made for the place, `{ account }`, has a type of its own whatever its members are.)
    const same = !to || to.id === typeAt(mod, value).id || skipOuter(mod, value).kind === k.ObjectLiteralExpression;
    return same ? types() : [];
  };
  /** The names declared in the function, and what a member is read of: each name, and each member of an object. */
  const names = new Map<string, Ast.Node>();
  const receivers = new Map<string, Ast.Node[]>();
  const members = new Map<string, Ast.PropertyAccessExpression[]>();
  const put = <T,>(into: Map<string, T[]>, key: string, node: T) => void into.set(key, [...(into.get(key) ?? []), node]);
  const visit = (node: Ast.Node): void => {
    const reflected = node.kind === k.CallExpression ? handedThrough(mod, node as Ast.CallExpression) : undefined;
    if (reflected) {
      const { fn: target, given, list } = reflected;
      const into = () => functionsCalled(mod, target).fns;
      given.forEach((argument, index) => argument.kind !== k.SpreadElement && add(argument, undefined, into, false, () => declared(target, index)));
      if (list) add(list, undefined, into, false, () => declared(target), 'items');
    } else if (node.kind === k.CallExpression || node.kind === k.NewExpression) {
      const call = node as Ast.CallExpression;
      const into = () => functionsCalled(mod, call.expression).fns;
      const callee = skipOuter(mod, call.expression);
      if (callee.kind === k.PropertyAccessExpression && READ_BY_KEY.has(textOf(mod, callee))) {
        // `Reflect.get(account, 'isPrivate')`: read by a key of any name.
        add(call.arguments?.[0], () => undefined, none, false, nothing, undefined, 'key');
      } else (call.arguments ?? []).forEach((argument, index) => {
        if (argument.kind !== k.SpreadElement) add(argument, undefined, into, false, generic(argument, () => declared(call.expression, index)), undefined, 'handed');
      });
    } else if (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) {
      const element = node as Ast.JsxOpeningLikeElement;
      const tag = element.tagName;
      if (!(tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text))) {
        const into = () => {
          const component = tagComponent(mod, element);
          return component.fn && !component.packaged ? [component.fn] : functionsCalled(mod, tag).fns;
        };
        const { properties } = element.attributes;
        for (const [index, attribute] of properties.entries()) {
          if (attribute.kind === k.JsxSpreadAttribute) {
            const after = new Set(namesAfter(properties, index));
            add((attribute as Ast.JsxSpreadAttribute).expression, contextual(element.attributes), into, false, () => declared(tag, 0), undefined, undefined, after);
          } else {
            const { initializer, name } = attribute as Ast.JsxAttribute;
            const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
            if (value) {
              const prop = (name as Ast.Identifier).text;
              add(value, undefined, into, false, generic(value, () => declared(tag, 0).flatMap((props) => mod.facts.propertyType(constraintOf(mod, props), prop) ?? [])), undefined, 'handed');
            }
          }
        }
      }
    } else if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).type) {
      const declaration = node as Ast.VariableDeclaration;
      add(declaration.initializer, () => typeAt(mod, declaration.name), none, false, nothing, undefined, 'here');
    } else if (node.kind === k.ReturnStatement) add((node as Ast.ReturnStatement).expression, undefined, none, ownReturn(node));
    else if (node.kind === k.ArrowFunction && (node as Ast.ArrowFunction).body.kind !== k.Block) add((node as Ast.ArrowFunction).body, undefined, none, node === fn);
    else if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken) {
      const assignment = node as Ast.BinaryExpression;
      add(assignment.right, () => typeAt(mod, assignment.left), none, false, nothing, undefined, 'here');
    } else if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
      add((node as Ast.AsExpression).expression, () => typeAt(mod, node), none, false, nothing, undefined, 'here');
    } else if (node.kind === k.ElementAccessExpression && skipOuter(mod, (node as Ast.ElementAccessExpression).argumentExpression) !== (node as Ast.ElementAccessExpression).argumentExpression) {
      // `account['isPrivate' as keyof Known]`: a key the code says is one of the type's.
      add((node as Ast.ElementAccessExpression).expression, () => undefined, none, false, nothing, undefined, 'key');
    } else if (node.kind === k.PropertyAccessExpression) {
      const receiver = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
      if (receiver.kind === k.Identifier) put(receivers, (receiver as Ast.Identifier).text, receiver);
      else if (receiver.kind === k.PropertyAccessExpression) put(members, receiver.getText(fn.getSourceFile()), receiver as Ast.PropertyAccessExpression);
    }
    if (node.kind === k.Parameter || node.kind === k.VariableDeclaration || node.kind === k.BindingElement) {
      const { name } = node as Ast.VariableDeclaration;
      if (name?.kind === k.Identifier) names.set((name as Ast.Identifier).text, name);
    }
    node.forEachChild(visit);
  };
  /** Whether a `return` is the function's, not one of a function in it. */
  const ownReturn = (node: Ast.Node): boolean => {
    let at = node.parent;
    while (!isFnNode(mod, at)) at = at.parent;
    return at === fn;
  };
  visit(fn);
  // What a test of a loosely typed name or member leaves it typed as, where it is read (`'imageUrl' in account && account.imageUrl`).
  const narrowed = (value: Ast.Node, reads: readonly Ast.Node[], part?: Part) =>
    found.push({ value, to: () => undefined, into: none, kept: () => undefined, returned: false, also: () => reads.map((read) => typeAt(mod, read)), part });
  for (const [name, declaration] of names) if (receivers.has(name)) narrowed(declaration, receivers.get(name)!);
  for (const reads of members.values()) narrowed(reads[0]!.expression, reads, { member: reads[0]!.name.text });
  prefetchTypes(mod, found.map((each) => each.value));
  const kept = found.map(({ value, to: asked, into: runs, kept: keeps, returned, also, part, untyped, over = NONE_OVER }) => {
    const [to, into] = [once(asked), once(runs)];
    const letsOut = () => {
      const place = to();
      return !!place && (!!(place.flags & mod.host.backend.sync.TypeFlags.Any) || (untyped === 'here' && looselyTyped(mod, place)) || takesAnyKey(mod, place));
    };
    // (Handed to a package, its reads are the type's it is given: `console.log(account)`.)
    const out = untyped && !madeInPlace(mod, value) ? once(() => untyped === 'key' || (letsOut() && (untyped === 'here' || into().some((each) => !isExternalPath(each.getSourceFile().fileName))))) : undefined;
    const walked = new Map<string, LetOut>();
    return {
      from: typeAt(mod, value), to, also: once(also), part, into, kept: once(keeps), returned, over,
      get out() {
        return out?.() ? (path: readonly string[], items: boolean) => {
          const id = `${path.join('.')}:${items}`;
          let effects = walked.get(id);
          if (!effects) walked.set(id, (effects = { fn, effects: looseUseOf(mod, fn, value, path, items) }));
          return effects;
        } : undefined;
      },
    };
  });
  // What `widenedTypes` asks of each value's type first, in one round trip.
  mod.facts.prefetchInputs(kept.map((each) => each.from));
  mod.handedOnIn.set(id, kept);
  return kept;
}

/** Whether a type of an object is read by any key (`Record<string, unknown>`): the key says what is read, not the type. */
function takesAnyKey(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const own = withoutNullish(mod, type);
  return !!(own.flags & TypeFlags.Object) && !mod.facts.isList(own) && !mod.facts.callSignaturesOf(own).length &&
    mod.checker.getIndexInfosOfType(own).some((info) => !!(info.keyType.flags & TypeFlags.String));
}

/** Whether a value is an object written there, or a const that is one: no data (what it spreads is a value of its own). */
function madeInPlace(mod: ModuleAnalysis, value: Ast.Node): boolean {
  const k = mod.kind;
  const plain = skipOuter(mod, value);
  if (plain.kind === k.ObjectLiteralExpression) return true;
  const declaration = plain.kind === k.Identifier ? declarationOf(mod, plain) : undefined;
  const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
  return !!initializer && skipOuter(mod, initializer).kind === k.ObjectLiteralExpression;
}

/**
 * The function a call runs through the language (`image.call(null, account)`, `.apply(null, [account])`, `.bind(null, account)`,
 * `Reflect.apply(image, null, [account])`), with the arguments it hands on, or the list that holds them.
 */
function handedThrough(mod: ModuleAnalysis, call: Ast.CallExpression): { fn: Ast.Node; given: readonly Ast.Node[]; list?: Ast.Node } | undefined {
  const k = mod.kind;
  const callee = skipOuter(mod, call.expression);
  if (callee.kind !== k.PropertyAccessExpression) return undefined;
  const { expression: owner, name } = callee as Ast.PropertyAccessExpression;
  const own = owner.kind === k.Identifier && (owner as Ast.Identifier).text === 'Reflect';
  if (name.text !== 'apply' && (own || (name.text !== 'call' && name.text !== 'bind'))) return undefined;
  const [fn, given] = own ? [call.arguments[0], call.arguments.slice(2)] : [owner, call.arguments.slice(1)];
  if (!fn) return undefined;
  if (name.text !== 'apply') return { fn, given };
  const list = given[0] && skipOuter(mod, given[0]);
  return list?.kind === k.ArrayLiteralExpression ? { fn, given: (list as Ast.ArrayLiteralExpression).elements } : { fn, given: [], ...(list ? { list } : {}) };
}

/**
 * The variable of a module, or the class, that keeps a value for functions that are not handed it: the context a provider is
 * given it for, the store or object a method of which takes it (`store.setState({ account })`, `cache.set(id, account)`), the
 * one assigned to (`current = account`, `holder.account = account`, `this.account = account`).
 */
export function keptIn(mod: ModuleAnalysis, value: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  let child = value;
  let node = value.parent;
  // (A member of an object or list made for the place, and what a function given to it returns: `set(() => ({ account }))`.)
  while (node && (WRAPS.some((kind) => node.kind === k[kind]) || (node.kind === k.ArrowFunction && (node as Ast.ArrowFunction).body.pos === child.pos))) {
    child = node;
    node = node.parent;
  }
  let place: Ast.Node | undefined;
  if (node?.kind === k.CallExpression && child.pos !== (node as Ast.CallExpression).expression.pos) place = (node as Ast.CallExpression).expression;
  else if (node?.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken) place = (node as Ast.BinaryExpression).left;
  else if (node?.kind === k.JsxAttribute) place = (node.parent.parent as Ast.JsxOpeningLikeElement).tagName;
  if (!place) return undefined;
  const root = rootOf(mod, place);
  if (root.kind === k.ThisKeyword) {
    for (let at: Ast.Node | undefined = root.parent; at; at = at.parent) if (at.kind === k.ClassDeclaration || at.kind === k.ClassExpression) return at;
    return undefined;
  }
  if (root.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, root);
  if (declaration?.kind !== k.VariableDeclaration || isExternalPath(declaration.getSourceFile().fileName)) return undefined;
  // (One of another module is imported from it, so no function's.)
  if (declaration.getSourceFile().fileName === mod.file) for (let at: Ast.Node | undefined = declaration.parent; at; at = at.parent) if (isFnNode(mod, at)) return undefined;
  return declaration;
}

/** What a value is written inside of on its way to the place that takes it. */
const WRAPS = ['ObjectLiteralExpression', 'PropertyAssignment', 'ShorthandPropertyAssignment', 'SpreadAssignment', 'ArrayLiteralExpression', 'SpreadElement',
  'ParenthesizedExpression', 'AsExpression', 'SatisfiesExpression', 'NonNullExpression', 'ConditionalExpression', 'JsxExpression'] as const satisfies readonly (keyof typeof Ast.SyntaxKind)[];

/** Expressions that are no object and hold none. */
export const NOTHING_HELD = ['StringLiteral', 'NoSubstitutionTemplateLiteral', 'TemplateExpression', 'NumericLiteral', 'TrueKeyword', 'FalseKeyword', 'NullKeyword',
  'JsxElement', 'JsxSelfClosingElement', 'JsxFragment', 'PrefixUnaryExpression', 'TypeOfExpression', 'VoidExpression'] as const satisfies readonly (keyof typeof Ast.SyntaxKind)[];

function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

/** Where data starts at a place of a type. */
export interface Start {
  /** The functions of the project the place is in. */
  readonly fns: readonly FnNode[];
  /** The function that hands the data there, whose callers are given what it returns: the only one of `fns` where that is no function's. */
  readonly around: FnNode | undefined;
  /** What keeps the data, where the place is in no function (see `keptIn`). */
  readonly kept: Ast.Node | undefined;
}

/**
 * For data handed to a place typed `type`: by the id of `type` and of each type below it, the types its values are handed
 * on to that name a field of the schema it does not. Undefined where there is none.
 */
export function widenedTypes(mod: ModuleAnalysis, type: Sync.Type, { fns, around, kept }: Start): Widened | undefined {
  const inside = !around || fns.some((fn) => same(fn, around));
  const id = `${type.id}:${fns.map(keyOf).join(',')}:${inside && around ? keyOf(around) : ''}:${kept ? keyOf(kept) : ''}`;
  let known = mod.widened.get(id);
  if (!known) mod.widened.set(id, (known = findWidened(mod, type, fns, inside ? around : undefined, kept)));
  if (inside || !known.returned) return known.widened;
  // What it is handed to gives it back (`image(known(account))`): the function that hands it there may hand that on.
  const back = `${id}:${keyOf(around)}`;
  let given = mod.widened.get(back);
  if (!given) mod.widened.set(back, (given = findWidened(mod, type, [...fns, around], around, kept)));
  return given.widened;
}

/** `origin` is the function of `fns` the data is made in: what it returns goes to its callers. */
function findWidened(mod: ModuleAnalysis, type: Sync.Type, fns: readonly FnNode[], origin: FnNode | undefined, kept: Ast.Node | undefined): { widened: Widened | undefined; returned: boolean } {
  const { TypeFlags } = mod.host.backend.sync;
  const queue = fns.filter((fn) => !!fn.body && !isExternalPath(fn.getSourceFile().fileName));
  if (!queue.length && !kept) return { widened: undefined, returned: false };
  const membersOf = (given: Sync.Type): Sync.Type[] => {
    const bare = withoutNullish(mod, constraintOf(mod, given));
    const each = bare.flags & TypeFlags.Union ? [...(bare as Sync.UnionOrIntersectionType).getTypes()] : [bare];
    return each.filter((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)));
  };
  const plain = (member: Sync.Type) => !mod.facts.isList(member) && !mod.facts.direct(member).length && !mod.facts.callSignaturesOf(member).length;
  /** The properties of a type of the project's that can hold data. */
  const namesOf = (member: Sync.Type) => new Set(mod.checker.getPropertiesOfType(member).map((property) => property.name));

  // The types whose values may be the data, or a part of it, each with those its values come from: itself, and what was
  // handed to a place typed so (`{ slug, name }` to `{ slug }`, handed on to `{ slug, imageUrl }`), and what was written
  // over the data on every way there.
  const held = new Map<number, Map<number, ReadonlySet<string>>>();
  const types = new Map<number, Sync.Type>();
  const names = new Map<number, ReadonlySet<string>>();
  const hold = (given: Sync.Type, depth: number): void => {
    for (const member of membersOf(given)) {
      if (mod.facts.isList(member)) {
        for (const item of listItemTypes(mod, member)) hold(item, depth);
        continue;
      }
      if (!plain(member) || held.has(member.id)) continue;
      const properties = mod.checker.getPropertiesOfType(member).filter((property) => mod.schema.isFieldName(property.name));
      if (!properties.length) continue;
      held.set(member.id, new Map([[member.id, NONE_OVER]]));
      types.set(member.id, member);
      names.set(member.id, namesOf(member));
      if (depth >= DEPTH) continue;
      for (const each of mod.facts.typesOfSymbols(properties)) hold(each, depth + 1);
    }
  };
  hold(type, 0);
  if (!held.size) return { widened: undefined, returned: false };

  // The types of data at a place that says nothing of it (`account: unknown`, `object`): a value typed so may be any of them.
  const loose = new Map<number, Sync.Type>();
  const isLoose = (given: Sync.Type): boolean => {
    if (given.flags & TypeFlags.Unknown) return true;
    const bare = withoutNullish(mod, constraintOf(mod, given));
    if (bare.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
    return !!(bare.flags & TypeFlags.Object) && plain(bare) && !mod.checker.getPropertiesOfType(bare).length;
  };

  /** Whether a value of the type is the data, or holds it: itself, an item of it, a member of an object made of it, what a function takes. */
  const holds = (given: Sync.Type, depth: number): boolean => (loose.size > 0 && isLoose(given)) || membersOf(given).some((member) => {
    if (held.has(member.id)) return true;
    if (mod.facts.direct(member).length) return false;
    if (mod.facts.isList(member)) return listItemTypes(mod, member).some((item) => holds(item, depth));
    if (depth >= 2 || mod.facts.callSignaturesOf(member).length) return false;
    const properties = mod.checker.getPropertiesOfType(member);
    // (An object of a library, an element or a map, with members by the dozen: no props or options object of the project.)
    if (!properties.length || properties.length > 60) return false;
    const types = mod.facts.typesOfSymbols(properties);
    if (types.length > 1) mod.facts.prefetchInputs(types);
    return types.some((each) => holds(each, depth + 1));
  });
  const out = new Map<number, LetOut[]>();
  const handed = new Set<string>();
  /** Where in a value of a type the data may be: itself, an item of a list, or a member down to `DEPTH`. */
  const placesIn = (given: Sync.Type, path: readonly string[], items: boolean): { path: readonly string[]; items: boolean; id: number }[] => {
    if (loose.size && isLoose(given)) return [...loose.keys()].map((id) => ({ path, items, id }));
    return membersOf(given).flatMap((member) => {
      if (held.has(member.id)) return [{ path, items, id: member.id }];
      if (mod.facts.direct(member).length || mod.facts.callSignaturesOf(member).length) return [];
      if (mod.facts.isList(member)) return items ? [] : listItemTypes(mod, member).flatMap((item) => placesIn(item, path, true));
      if (items || path.length >= 2) return [];
      const properties = mod.checker.getPropertiesOfType(member);
      if (properties.length > 60) return [];
      const types = mod.facts.typesOfSymbols(properties);
      return properties.flatMap((property, index) => (types[index] && holds(types[index], path.length) ? placesIn(types[index], [...path, property.name], false) : []));
    });
  };
  const letOut = (each: HandedOn): void => {
    const walk = each.out;
    if (!walk) return;
    for (const { path, items, id } of placesIn(each.from, [], false)) {
      const found = walk(path, items);
      for (const root of held.get(id)?.keys() ?? []) if (!out.get(root)?.includes(found)) out.set(root, [...(out.get(root) ?? []), found]);
    }
  };
  let grown = false;
  /** Compares a value's type with its place's, member by member: the place holds what the value does, but for what is written over it. */
  const compare = (from: Sync.Type, to: Sync.Type, depth: number, over = NONE_OVER): void => {
    const values = loose.size && isLoose(from) ? [...loose.values()] : membersOf(from);
    if (isLoose(to)) {
      for (const given of values) {
        if (!held.has(given.id) || loose.has(given.id)) continue;
        loose.set(given.id, given);
        grown = true;
      }
      return;
    }
    for (const given of values) {
      for (const place of membersOf(to)) {
        if (given.id === place.id) continue;
        if (mod.facts.isList(given) || mod.facts.isList(place)) {
          if (mod.facts.isList(given) && mod.facts.isList(place)) for (const item of listItemTypes(mod, given)) for (const at of listItemTypes(mod, place)) compare(item, at, depth);
          continue;
        }
        const takes = mod.facts.callSignaturesOf(given);
        if (takes.length) {
          // A function given where one is called: it is handed what the place's declares, and may name more of it.
          for (const signature of mod.facts.callSignaturesOf(place)) {
            for (const own of takes) {
              const count = Math.min(own.parameters.length, signature.parameters.length);
              for (let index = 0; index < count; index++) if (depth < DEPTH) compare(mod.facts.parameterType(signature, index), mod.facts.parameterType(own, index), depth + 1);
            }
          }
          continue;
        }
        if (!plain(given) || !plain(place)) continue;
        const at = mod.checker.getPropertiesOfType(place);
        const from = held.get(given.id);
        if (from) {
          hold(place, 0);
          const into = held.get(place.id);
          for (const [root, before] of into ? from : []) {
            const known = into!.get(root);
            const written = new Set([...before, ...over].filter((name) => !known || known.has(name)));
            if (known?.size === written.size) continue;
            into!.set(root, written);
            grown = true;
          }
        }
        if (depth >= DEPTH || at.length > 60) continue;
        const own = names.get(given.id) ?? namesOf(given);
        for (const property of at) {
          if (!own.has(property.name) || over.has(property.name)) continue;
          const has = mod.facts.propertyType(given, property.name);
          const wants = mod.facts.propertyType(place, property.name);
          if (has && wants && has.id !== wants.id) compare(has, wants, depth + 1);
        }
      }
    }
  };

  const partOf = ({ from, part }: HandedOn): readonly Sync.Type[] => {
    if (!part) return [from];
    if (part === 'items') return listItemTypes(mod, from);
    return membersOf(from).flatMap((member) => mod.facts.propertyType(member, part.member) ?? []);
  };
  const reached: FnNode[] = [];
  const reach = (fn: FnNode): void => {
    if (!fn.body || isExternalPath(fn.getSourceFile().fileName) || reached.some((each) => same(each, fn))) return;
    reached.push(fn);
    grown = true;
  };
  // The functions that have the data without being handed it: what they return goes to their callers. (What one that is
  // handed it returns goes back to a function already reached.)
  const origins: { fn: FnNode; asked: boolean }[] = [];
  const originate = (fn: FnNode): void => {
    reach(fn);
    if (!origins.some((each) => same(each.fn, fn))) origins.push({ fn, asked: false });
  };
  const keeping: Ast.Node[] = [];
  const keep = (declaration: Ast.Node | undefined): void => {
    if (!declaration || keeping.some((each) => same(each, declaration))) return;
    keeping.push(declaration);
    grown = true;
    for (const fn of mod.host.functionsNaming(declaration)) originate(fn);
  };
  const handedOnOf = (fn: FnNode) => (fn.getSourceFile().fileName === mod.file ? handedOn(mod, fn) : mod.host.handedOnFor(fn));
  /** Whether a type is one of the data's, or a function's that gives it (`return () => known`). */
  const gives = (given: Sync.Type | undefined): boolean => !!given && (holds(given, 0) ||
    mod.facts.callSignaturesOf(withoutNullish(mod, given)).some((signature) => holds(mod.checker.getReturnTypeOfSignature(signature), 0)));
  const returnsHeld = (fn: FnNode): boolean => !isExternalPath(fn.getSourceFile().fileName) &&
    handedOnOf(fn).some((each) => each.returned && membersOf(each.from).length > 0 && (gives(each.from) || gives(each.to())));
  for (const fn of queue) reach(fn);
  if (origin) originate(origin);
  keep(kept);
  while (grown) {
    grown = false;
    for (const each of [...origins]) {
      if (each.asked || !returnsHeld(each.fn)) continue;
      each.asked = true;
      for (const fn of mod.host.functionsNaming(each.fn)) originate(fn);
    }
    for (const fn of [...reached]) {
      for (const each of handedOnOf(fn)) {
        const functions = mod.facts.callSignaturesOf(withoutNullish(mod, each.from)).length > 0;
        if (!functions && !holds(each.from, 0)) continue;
        if (!functions) {
          keep(each.kept());
          letOut(each);
        }
        const to = each.to();
        for (const from of partOf(each)) for (const more of each.also()) compare(from, more, 0, each.over);
        if (to) compare(each.from, to, 0, each.over);
        else if (!each.also().length) continue;
        if (functions && !(to ? mod.facts.callSignaturesOf(withoutNullish(mod, to)) : []).some((signature) =>
          signature.parameters.some((_, index) => holds(mod.facts.parameterType(signature, index), 0)))) continue;
        for (const into of each.into()) {
          handed.add(keyOf(into));
          reach(into);
        }
      }
    }
  }
  const wider = new Map<number, WiderType[]>();
  for (const [id, roots] of held) {
    for (const [root, over] of roots) {
      const more = [...names.get(id)!].some((name) => !names.get(root)!.has(name) && !over.has(name) && mod.schema.isFieldName(name));
      if (more) wider.set(root, [...(wider.get(root) ?? []), { type: types.get(id)!, over }]);
    }
  }
  return { widened: wider.size || out.size ? { types: wider, out, handed } : undefined, returned: !origin && fns.some(returnsHeld) };
}
