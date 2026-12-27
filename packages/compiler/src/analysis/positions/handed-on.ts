/**
 * What a function hands on in its body: each value given to a place with a type of its own (an argument, a prop, a const
 * with a type, a return, a cast), asked by `widenedTypes` of every function schema data reaches.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { callbacksIn } from '../callbacks/bound-callbacks.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { functionsCalled, functionsHeld } from '../callbacks/function-values.ts';
import { isExternalPath } from '../builtins.ts';
import { isFnNode, isFunctionBoundary, isFunctionLiteral, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, prefetchTypes, rootOf, signatureOf, typeAt } from '../checker-access.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { looseEffects, looselyTyped } from '../packages/loose-places.ts';
import { tagComponent } from '../spreads/returned-items.ts';
import type { Effects } from '../generic-effects.ts';
import { looseUseOf } from '../packages/loose-uses.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { usesOf } from '../argument-sites.ts';
import { keyNames, listedKey, listsOtherKeys } from './listed-keys.ts';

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
  readonly out: Walk | undefined;
  /** As `out`, for a part of the value the place types any (`const box: { w?: any } = { w: account }`). */
  readonly inside: Walk | undefined;
  /** The functions of the project the value is, where it is one (`accounts.map(image)`). */
  given(): readonly FnNode[];
  /** Set for no value but a parameter of the function whose type is written: which one, for data a place hands it by its type alone (`accounts.map((a: any) => a.imageUrl)`). */
  readonly parameter: number | undefined;
  /** Which argument of a call the value is, or which prop of a component: what a function reached by a type written apart from it (`const table: { run: (what: Known) => string } = { run: image }`) declares there counts too. */
  readonly at: { readonly index: number; readonly prop?: string } | undefined;
}

/** What the function does with the data at `path` in a value of it, or in the items of the list there. */
export type Walk = (path: readonly string[], items: boolean) => LetOut;

/** What a function does with a value of the data it lets out of its type. */
export interface LetOut {
  readonly fn: FnNode;
  readonly effects: Effects;
  /** The empty list it is put in there, typed any, with the type written: `const rows: Known[] = []`. */
  readonly grown?: string | undefined;
}

/** Where a value may be let out of its type: in the function itself, or by a function of the project it is handed to; or read by a key that is cast. */
type Untyped = 'here' | 'handed' | 'key';

export type Part = 'items' | { readonly member: string };

/** The language's functions that read a field of their first argument by the key they are given, whatever its type names. */
const READ_BY_KEY = new Set(['Reflect.get', 'Object.hasOwn']);

export const NONE_OVER: ReadonlySet<string> = new Set();

const NOTHING_DONE: Effects = { reads: [], transfers: [], sources: [], unresolved: [] };

/** What `handedOn` notes of a value: as in `HandedOn`, all but the value left out where there is nothing to say. */
interface Handing {
  /** Left out, what the checker expects where the value is written. */
  readonly to?: () => Sync.Type | undefined;
  readonly into?: () => readonly FnNode[];
  readonly returned?: boolean;
  readonly also?: () => readonly Sync.Type[];
  readonly part?: Part | undefined;
  readonly untyped?: Untyped | undefined;
  readonly over?: ReadonlySet<string>;
  /** Whether it is typed any only by what a function out of the project is run with (see `filledIn`). */
  readonly filled?: () => boolean;
  /** Whether it is let out as itself alone: an object that holds the data keeps its type (`throw new Missing(account)`, caught with `instanceof`). */
  readonly whole?: boolean;
  /** See `HandedOn.at`. */
  readonly at?: HandedOn['at'];
  /** The name of the variable the value is put in, where it is: see `typedByUse`. */
  readonly put?: Ast.Node | undefined;
}

/** A value read by a key its type does not say, or thrown. */
const BY_KEY: Handing = { to: () => undefined, untyped: 'key' };

/** The values handed on in the body of a function of this module, whose types the checker is asked in one request. */
export function handedOn(mod: ModuleAnalysis, fn: FnNode): readonly HandedOn[] {
  const id = keyOf(fn);
  const known = mod.handedOnIn.get(id);
  if (known) return known;
  const k = mod.kind;
  const found: (Handing & { readonly value: Ast.Node; readonly kept: () => Ast.Node | undefined; readonly given: () => readonly FnNode[] })[] = [];
  const none = (): readonly FnNode[] => [];
  /** The name a value is put in, `rows` of `rows.push(...)`, `rows[0] = ...` and `rows = ...`. */
  const rootNamed = (place: Ast.Node | undefined): Ast.Node | undefined => {
    const plain = place && skipOuter(mod, place);
    const name = plain?.kind === k.ElementAccessExpression ? skipOuter(mod, (plain as Ast.ElementAccessExpression).expression) : plain;
    return name?.kind === k.Identifier ? name : undefined;
  };
  const saidKey = castKeys(mod, fn);
  const contextual = (node: Ast.Node) => () => mod.checker.getContextualType(node as Ast.Expression);
  const add = (value: Ast.Node | undefined, how: Handing = {}) => {
    if (!value) return;
    const plain = skipOuter(mod, value);
    if (NOTHING_HELD.some((kind) => plain.kind === k[kind])) return;
    const { to = contextual(value), into = none, over = NONE_OVER } = how;
    const given = once((): readonly FnNode[] => (mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, value))).length ? callbacksIn(mod, plain).fns : []));
    found.push({
      ...how,
      value,
      to,
      // A function handed on (`accounts.map(image)`) is run with what the place gives it.
      into: () => [...into(), ...(isFnNode(mod, plain) ? [] : given())],
      kept: () => (into().length ? undefined : keptIn(mod, value)),
      given,
    });
    // `{ ...account }` made for the place: the spread hands its members on.
    if (plain.kind === k.ObjectLiteralExpression) {
      const { properties } = plain as Ast.ObjectLiteralExpression;
      properties.forEach((property, index) => {
        if (property.kind !== k.SpreadAssignment) return;
        add((property as Ast.SpreadAssignment).expression, { ...how, to, returned: false, over: new Set([...over, ...namesAfter(properties, index)]) });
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
  /** What a component declares for a prop. */
  const propTypes = (tag: Ast.Node, prop: string) => declared(tag, 0).flatMap((props) => mod.facts.propertyType(constraintOf(mod, props), prop) ?? []);
  /** The type of a prop where it is given. (The checker gives `unknown` for one typed any.) */
  const propPlace = (value: Ast.Node, tag: Ast.Node, prop: string): Sync.Type | undefined => {
    const place = contextual(value)();
    return place && place.flags & mod.host.backend.sync.TypeFlags.Unknown ? propTypes(tag, prop)[0] ?? place : place;
  };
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
      given.forEach((argument, index) => argument.kind !== k.SpreadElement && add(argument, { into, also: () => declared(target, index) }));
      if (list) add(list, { into, also: () => declared(target), part: 'items' });
    } else if (node.kind === k.CallExpression || node.kind === k.NewExpression) {
      const call = node as Ast.CallExpression;
      const into = once(() => functionsHeld(mod, call.expression));
      const callee = skipOuter(mod, call.expression);
      // `get(account, name as keyof Known)`: a function given a key the code says is one of the type's.
      if (call.arguments?.some((argument) => isKeyCast(mod, argument) || (argument.kind === k.Identifier && saidKey(argument)))) {
        for (const argument of call.arguments) if (!saidKey(argument)) add(argument, BY_KEY);
      }
      if (callee.kind === k.PropertyAccessExpression && READ_BY_KEY.has(textOf(mod, callee))) {
        // `Reflect.get(account, 'isPrivate')`: read by a key of any name.
        add(call.arguments?.[0], BY_KEY);
      } else (call.arguments ?? []).forEach((argument, index) => {
        if (argument.kind !== k.SpreadElement) {
          add(argument, { into, also: generic(argument, () => declared(call.expression, index)), at: { index }, untyped: 'handed', filled: once(() => filledIn(mod, call, index)), put: rootNamed(callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).expression : undefined) });
          // `new Map<string, any>([['a', account]])`: each value of the lists it is made of.
          if (node.kind === k.NewExpression) for (const leaf of leavesOf(mod, argument)) add(leaf, { untyped: 'handed', filled: once(() => filledIn(mod, call, index, leaf)) });
        }
      });
    } else if (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) {
      const element = node as Ast.JsxOpeningLikeElement;
      const tag = element.tagName;
      if (!(tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text))) {
        const into = () => {
          const component = tagComponent(mod, element);
          return component.fn && !component.packaged ? [component.fn] : functionsHeld(mod, tag);
        };
        const { properties } = element.attributes;
        for (const [index, attribute] of properties.entries()) {
          if (attribute.kind === k.JsxSpreadAttribute) {
            const after = new Set(namesAfter(properties, index));
            add((attribute as Ast.JsxSpreadAttribute).expression, { to: contextual(element.attributes), into, also: () => declared(tag, 0), at: { index: 0 }, over: after });
          } else {
            const { initializer, name } = attribute as Ast.JsxAttribute;
            const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
            if (value) {
              const prop = (name as Ast.Identifier).text;
              add(value, { to: () => propPlace(value, tag, prop), into, also: generic(value, () => propTypes(tag, prop)), at: { index: 0, prop }, untyped: 'handed' });
            }
          }
        }
        // `<Slot>{account}</Slot>`
        const children = element.parent.kind === k.JsxElement ? (element.parent as Ast.JsxElement).children : [];
        for (const child of children) if (child.kind === k.JsxExpression) {
          const { expression } = child as Ast.JsxExpression;
          add(expression, { to: () => propPlace(expression!, tag, 'children'), into, at: { index: 0, prop: 'children' }, untyped: 'handed' });
        }
      }
    } else if (node.kind === k.TaggedTemplateExpression) {
      const { tag, template } = node as Ast.TaggedTemplateExpression;
      const into = () => functionsCalled(mod, tag).fns;
      if (template.kind === k.TemplateExpression) for (const span of (template as Ast.TemplateExpression).templateSpans) add(span.expression, { into, untyped: 'handed' });
    } else if (node.kind === k.ThrowStatement) add((node as Ast.ThrowStatement).expression, { ...BY_KEY, whole: true });
    else if ((node.kind === k.VariableDeclaration || node.kind === k.PropertyDeclaration || node.kind === k.Parameter) && (node as Ast.VariableDeclaration).type) {
      // `const w: Pictured = account`, a class's `w: Pictured = account`, a parameter's `(w: Pictured = account) =>`.
      const { name, initializer } = node as Ast.VariableDeclaration;
      add(initializer, { to: () => typeAt(mod, name), untyped: 'here' });
    } else if (node.kind === k.BindingElement || node.kind === k.Parameter) add((node as Ast.BindingElement).initializer, { untyped: 'here' });
    else if (node.kind === k.ReturnStatement) add((node as Ast.ReturnStatement).expression, { returned: ownReturn(node), ...givenBack(node, (node as Ast.ReturnStatement).expression) });
    else if (node.kind === k.ArrowFunction && (node as Ast.ArrowFunction).body.kind !== k.Block) add((node as Ast.ArrowFunction).body, { returned: node === fn, ...givenBack((node as Ast.ArrowFunction).body, (node as Ast.ArrowFunction).body) });
    else if (node.kind === k.YieldExpression) add((node as Ast.YieldExpression).expression, { returned: ownReturn(node), ...givenBack(node, undefined) });
    else if (isAssignment(mod, node)) add(node.right, { to: () => typeAt(mod, node.left), untyped: 'here', put: rootNamed(node.left) });
    else if (node.kind === k.ForOfStatement && (node as Ast.ForOfStatement).initializer.kind !== k.VariableDeclarationList) {
      // `for (w of accounts)`, with `w` declared elsewhere.
      const { initializer, expression } = node as Ast.ForOfStatement;
      add(expression, { to: () => undefined, also: () => [typeAt(mod, initializer)], part: 'items', untyped: 'here', put: rootNamed(initializer) });
    } else if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
      add((node as Ast.AsExpression).expression, { to: () => typeAt(mod, node), untyped: 'here' });
    } else if (node.kind === k.ElementAccessExpression && saidKey((node as Ast.ElementAccessExpression).argumentExpression)) {
      // `account['isPrivate' as keyof Known]`: a key the code says is one of the type's.
      add((node as Ast.ElementAccessExpression).expression, BY_KEY);
    } else if (node.kind === k.ComputedPropertyName && node.parent.kind === k.BindingElement && saidKey((node as Ast.ComputedPropertyName).expression)) {
      // `const { [key]: url } = account`, with such a key.
      const taken = node.parent.parent.parent;
      if (taken.kind === k.VariableDeclaration) add((taken as Ast.VariableDeclaration).initializer, BY_KEY);
    } else if (node.kind === k.ObjectLiteralExpression || node.kind === k.ArrayLiteralExpression) {
      // `{ ...rows, [account.id]: account }`, `[...rows, account]`, with `rows` typed any: so is what is made of it.
      const parts = node.kind === k.ObjectLiteralExpression ? (node as Ast.ObjectLiteralExpression).properties : (node as Ast.ArrayLiteralExpression).elements;
      const spreads = parts.filter((each) => each.kind === k.SpreadAssignment || each.kind === k.SpreadElement) as readonly (Ast.SpreadAssignment | Ast.SpreadElement)[];
      if (spreads.length) {
        const to = once(() => spreads.flatMap(({ expression }) => {
          const type = withoutNullish(mod, typeAt(mod, expression));
          return mod.facts.isList(type) ? listItemTypes(mod, type) : [type];
        }).find((type) => !!(type.flags & mod.host.backend.sync.TypeFlags.Any)));
        for (const each of parts) {
          if (each.kind === k.PropertyAssignment) add((each as Ast.PropertyAssignment).initializer, { to, untyped: 'here' });
          else if (each.kind === k.ShorthandPropertyAssignment) add((each as Ast.ShorthandPropertyAssignment).name, { to, untyped: 'here' });
          else if (each.kind !== k.SpreadAssignment && each.kind !== k.SpreadElement) add(each, { to, untyped: 'here' });
        }
      }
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
    while (!isFunctionBoundary(mod, at)) at = at.parent;
    return at === fn;
  };
  /**
   * What a function gives back, where its own return type is written (`(): any => account` lets it out), or where it is
   * written for a call that takes any from it only by what it is run with (`useMemo<any>(() => account)`).
   */
  const givenBack = (node: Ast.Node, value: Ast.Node | undefined): Handing => {
    let at = node.parent;
    while (!isFunctionBoundary(mod, at)) at = at.parent;
    if ((at as FnNode).type) return { untyped: 'here' };
    const call = at.parent;
    const index = value && call?.kind === k.CallExpression ? (call as Ast.CallExpression).arguments.indexOf(at as Ast.Expression) : -1;
    return index < 0 ? {} : { untyped: 'handed', filled: once(() => filledIn(mod, call as Ast.CallExpression, index, value)) };
  };
  visit(fn);
  // What a test of a loosely typed name or member leaves it typed as, where it is read (`'imageUrl' in account && account.imageUrl`).
  const narrowed = (value: Ast.Node, reads: readonly Ast.Node[], part?: Part) =>
    found.push({ value, to: () => undefined, into: none, kept: () => undefined, given: none, also: () => reads.map((read) => typeAt(mod, read)), part });
  for (const [name, declaration] of names) if (receivers.has(name)) narrowed(declaration, receivers.get(name)!);
  for (const reads of members.values()) narrowed(reads[0]!.expression, reads, { member: reads[0]!.name.text });
  prefetchTypes(mod, found.map((each) => each.value));
  const kept = found.map(({ value, to: asked, into: runs = none, kept: keeps, returned = false, also = () => [], part, untyped, over = NONE_OVER, filled = () => false, given, put, whole, at }): HandedOn => {
    const [to, into] = [once(asked!), once(runs)];
    const typed = once(() => !!put && typedByUse(mod, put as Ast.Identifier));
    const letsOut = () => {
      const place = to();
      if (typed()) return false;
      if (filled()) return true;
      return !!place && (!!(place.flags & mod.host.backend.sync.TypeFlags.Any) || (untyped === 'here' && looselyTyped(mod, place)) || takesAnyKey(mod, place));
    };
    // (Handed to a package, its reads are the type's it is given: `console.log(account)`.)
    const inProject = () => untyped === 'here' || filled() || (value.parent.kind === k.NewExpression && keeps()?.kind === k.ClassDeclaration) || into().some((each) => !isExternalPath(each.getSourceFile().fileName));
    const out = untyped && (untyped === 'here' || !madeInPlace(mod, value) || filled()) ? once(() => untyped === 'key' || (letsOut() && inProject())) : undefined;
    const walked = new Map<string, LetOut>();
    const walk: Walk = (path, items) => {
      if (whole && (path.length || items)) return { fn, effects: NOTHING_DONE };
      const id = `${path.join('.')}:${items}`;
      let effects = walked.get(id);
      if (!effects) walked.set(id, (effects = { fn, effects: looseUseOf(mod, fn, value, path, items), grown: put && grownList(mod, put as Ast.Identifier, value) }));
      return effects;
    };
    return {
      from: typeAt(mod, value), to, also: once(also), part, into, kept: once(keeps), returned, over, given, parameter: undefined, at,
      get out() {
        return out?.() ? walk : undefined;
      },
      get inside() {
        return untyped && untyped !== 'key' && inProject() && !typed() ? walk : undefined;
      },
    };
  });
  fn.parameters?.forEach((parameter, index) => {
    if (!parameter.type) return;
    const walk: Walk = (path, items) => ({ fn, effects: looseEffects(mod, fn, index, path, items, 0) ?? NOTHING_DONE });
    kept.push({ from: typeAt(mod, parameter), to: () => undefined, also: () => [], part: undefined, into: none, kept: () => undefined, returned: false, over: NONE_OVER,
      given: none, parameter: index, at: undefined, out: walk, inside: walk });
  });
  // What `widenedTypes` asks of each value's type first, in one round trip.
  mod.facts.prefetchInputs(kept.map((each) => each.from));
  mod.handedOnIn.set(id, kept);
  return kept;
}

/** Whether a key of the function is one the code casts, there or where the const it names is made (`const key = name as keyof Known`). */
function castKeys(mod: ModuleAnalysis, fn: FnNode): (key: Ast.Node) => boolean {
  const k = mod.kind;
  const itemNames = new Set<string>();
  /** The names given the items of a list, found before the keys are looked at. */
  const nameItems = (node: Ast.Node): void => {
    if ((node.kind === k.Parameter || node.kind === k.VariableDeclaration) && (node as Ast.VariableDeclaration).name.kind === k.Identifier && listOf(mod, node)) {
      itemNames.add(((node as Ast.VariableDeclaration).name as Ast.Identifier).text);
    }
    node.forEachChild(nameItems);
  };
  nameItems(fn);
  /** What a variable is made with, and what a `let` is given later. */
  const valuesOf = ({ name, initializer }: Ast.VariableDeclaration): Ast.Node[] => [
    ...(initializer ? [initializer] : []),
    ...usesOf(mod, name as Ast.Identifier).flatMap((use) => (isAssignment(mod, use.parent) && same(use.parent.left, use) ? [use.parent.right] : [])),
  ];
  const saidKey = (key: Ast.Node): boolean => {
    if (skipOuter(mod, key) !== key) return !listedKey(mod, key, (declaration) => listOf(mod, declaration));
    if (key.kind !== k.Identifier || !(castNames(mod).has((key as Ast.Identifier).text) || itemNames.has((key as Ast.Identifier).text))) return false;
    const declaration = declarationOf(mod, key);
    if (declaration?.kind !== k.VariableDeclaration && declaration?.kind !== k.Parameter) return false;
    const list = listOf(mod, declaration);
    return list ? saidList(list) : declaration.kind === k.VariableDeclaration && valuesOf(declaration as Ast.VariableDeclaration).some((value) => forcesKey(mod, value));
  };
  /** Whether a list is cast, there or where the const it names is made (`['imageUrl'] as (keyof Known)[]`). What `Object.keys` lists is there. */
  const saidList = (list: Ast.Node): boolean => {
    if (isCast(mod, list)) return forcesKey(mod, list) && (!textOf(mod, skipOuter(mod, list)).startsWith('Object.keys(') || listsOtherKeys(mod, list, typeAt(mod, list)));
    if (list.kind !== k.Identifier || !castNames(mod).has((list as Ast.Identifier).text)) return false;
    const declaration = declarationOf(mod, list) as Ast.VariableDeclaration | undefined;
    return declaration?.kind === k.VariableDeclaration && !!declaration.initializer && isCast(mod, declaration.initializer) && saidList(declaration.initializer);
  };
  return saidKey;
}

/** The names of this module's variables made by a cast (`const key = name as keyof Known`): which keys to look at, before the checker is asked. */
function castNames(mod: ModuleAnalysis): ReadonlySet<string> {
  if (mod.castNames) return mod.castNames;
  const k = mod.kind;
  const names = new Set<string>();
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.VariableDeclaration) {
      const { name, initializer } = node as Ast.VariableDeclaration;
      if (name.kind === k.Identifier && isCast(mod, initializer)) names.add((name as Ast.Identifier).text);
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  return mod.castNames = names;
}

/** The list a name is given the items of: `for (const key of keys)`, `keys.map((key) => ...)`. */
function listOf(mod: ModuleAnalysis, declaration: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (declaration.kind === k.VariableDeclaration) {
    const loop = declaration.parent.parent;
    return loop?.kind === k.ForOfStatement ? (loop as Ast.ForOfStatement).expression : undefined;
  }
  const fn = declaration.parent;
  if (declaration.kind !== k.Parameter || !isFunctionLiteral(mod, fn) || (declaration as Ast.ParameterDeclaration).type) return undefined;
  const call = fn.parent;
  if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).arguments[0] !== fn) return undefined;
  let callee: Ast.Node = (call as Ast.CallExpression).expression;
  if (callee.kind !== k.PropertyAccessExpression) return undefined;
  callee = (callee as Ast.PropertyAccessExpression).expression;
  while (callee.kind === k.ParenthesizedExpression) callee = (callee as Ast.ParenthesizedExpression).expression;
  return callee;
}

/** Whether a value is a cast, but `as const`. */
function isCast(mod: ModuleAnalysis, value: Ast.Node | undefined): boolean {
  const k = mod.kind;
  let at = value;
  while (at?.kind === k.ParenthesizedExpression) at = (at as Ast.ParenthesizedExpression).expression;
  return (at?.kind === k.AsExpression || at?.kind === k.TypeAssertionExpression) && textOf(mod, (at as Ast.AsExpression).type) !== 'const';
}

/** Whether a value is a cast that may make a key of a name the type does not have: not `['slug'] as (keyof Known)[]`, whose names are the type's. */
function forcesKey(mod: ModuleAnalysis, value: Ast.Node | undefined): boolean {
  if (!isCast(mod, value)) return false;
  const k = mod.kind;
  const plain = skipOuter(mod, value!);
  const written = plain.kind === k.ArrayLiteralExpression ? (plain as Ast.ArrayLiteralExpression).elements.map((each) => skipOuter(mod, each)) : [plain];
  if (!written.length || !written.every((each) => each.kind === k.StringLiteral)) return true;
  let cast = value!;
  while (cast.kind === k.ParenthesizedExpression) cast = (cast as Ast.ParenthesizedExpression).expression;
  const type = typeAt(mod, cast);
  const names = keyNames(mod, type);
  return !written.every((each) => names.has((each as Ast.StringLiteral).text));
}

/** Whether an argument is cast to a type of keys, by how that is written (`as keyof Known`) or by the text it casts. */
function isKeyCast(mod: ModuleAnalysis, argument: Ast.Node): boolean {
  if (!forcesKey(mod, argument)) return false;
  const k = mod.kind;
  const plain = skipOuter(mod, argument);
  return plain.kind === k.StringLiteral || !!(typeAt(mod, plain).flags & mod.host.backend.sync.TypeFlags.StringLike);
}

/**
 * Whether a function out of the project is given a value at a place typed any, or gives any back for it, only by what it
 * is run with (`rows.push(account)` of an `any[]`, `useState<any>(account)`, `Object.assign({} as any, account)`): it
 * keeps the value for code that reads it untyped. One that writes `any` itself (`console.log(...data: any[])`) says what
 * it takes, and not what the project does with it.
 */
function filledIn(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, index: number, argument: Ast.Node = call.arguments![index]!): boolean {
  const { Any } = mod.host.backend.sync.TypeFlags;
  const place = mod.checker.getContextualType(argument as Ast.Expression);
  const given = !!place && !!(place.flags & Any);
  if (!given && !(typeAt(mod, call).flags & Any)) return false;
  const signature = signatureOf(mod, call);
  const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve() as FnNode | undefined;
  if (!declaration || !isExternalPath(declaration.getSourceFile().fileName)) return false;
  const written = given ? (declaration.parameters[index] ?? declaration.parameters.at(-1))?.type : declaration.type;
  return !!written && !/\bany\b/.test(written.getText(declaration.getSourceFile()));
}

/**
 * Whether a variable has the type of what is put in it (`const rows = []; rows.push(account)`, `let one; one = account`):
 * where a value is put in, the checker says any of it, and where it is read, what it holds by then. One it says any of
 * there too keeps the data untyped.
 */
function typedByUse(mod: ModuleAnalysis, name: Ast.Identifier): boolean {
  const k = mod.kind;
  const { Any, Never, Null, Undefined } = mod.host.backend.sync.TypeFlags;
  const declaration = declarationOf(mod, name) as Ast.VariableDeclaration | undefined;
  if (declaration?.kind !== k.VariableDeclaration || declaration.type || declaration.name.kind !== k.Identifier || declaration.getSourceFile().fileName !== mod.file) return false;
  const start = declaration.initializer && skipOuter(mod, declaration.initializer);
  const open = !start || start.kind === k.NullKeyword || (start.kind === k.Identifier && (start as Ast.Identifier).text === 'undefined') ||
    (start.kind === k.ArrayLiteralExpression && !(start as Ast.ArrayLiteralExpression).elements.length);
  if (!open || (start && isCast(mod, declaration.initializer))) return false;
  const uses = usesOf(mod, declaration.name as Ast.Identifier);
  const owner = (node: Ast.Node): Ast.Node => {
    let at = node.parent;
    while (at.parent && !isFunctionBoundary(mod, at)) at = at.parent;
    return at;
  };
  // (`let one = null; todos.forEach((todo) => { one = todo; })`: the checker says `one` is still null after it.)
  const untold = uses.some((use) => isPutIn(mod, use) && !same(owner(use), owner(declaration))) ? Any | Never | Null | Undefined : Any;
  return uses.every((use) => {
    if (isPutIn(mod, use)) return true;
    const type = withoutNullish(mod, typeAt(mod, use));
    return !(type.flags & untold) && !(mod.facts.isList(type) && listItemTypes(mod, type).some((item) => !!(item.flags & Any)));
  });
}

/** The declaration of an empty list a value is put in with the list's type written, where it has none or `any[]` (`const rows = []; todos.forEach((todo) => { rows.push(todo); })`). */
function grownList(mod: ModuleAnalysis, name: Ast.Identifier, value: Ast.Node): string | undefined {
  const k = mod.kind;
  const declaration = declarationOf(mod, name) as Ast.VariableDeclaration | undefined;
  if (declaration?.kind !== k.VariableDeclaration || declaration.name.kind !== k.Identifier) return undefined;
  const start = declaration.initializer;
  if (start?.kind !== k.ArrayLiteralExpression || (start as Ast.ArrayLiteralExpression).elements.length) return undefined;
  if (declaration.type && !/^(any\[\]|Array<any>)$/.test(declaration.type.getText(declaration.getSourceFile()))) return undefined;
  const { parent } = value;
  const whole = isAssignment(mod, parent) && parent.left.kind === k.Identifier;
  const type = mod.checker.typeToString(typeAt(mod, value));
  if (type.includes('...')) return undefined;
  return `${(declaration.parent as Ast.VariableDeclarationList).getText(declaration.getSourceFile()).split(/\s/, 1)[0]} ${name.text}: ${whole ? type : `${/[|&]|=>|^(keyof|typeof) /.test(type) ? `(${type})` : type}[]`} = []`;
}

/** Whether a use of a name only puts a value in it (`rows.push(...)`, `rows[0] = ...`, `rows = ...`, `for (rows of ...)`), or counts what is in it. */
function isPutIn(mod: ModuleAnalysis, use: Ast.Node): boolean {
  const k = mod.kind;
  const { parent } = use;
  if (isAssignment(mod, parent)) return same(parent.left, use);
  if (parent.kind === k.ForOfStatement) return same((parent as Ast.ForOfStatement).initializer, use);
  if (parent.kind === k.ElementAccessExpression) return same((parent as Ast.ElementAccessExpression).expression, use) && isAssignment(mod, parent.parent) && same(parent.parent.left, parent);
  if (parent.kind !== k.PropertyAccessExpression) return false;
  const { text } = (parent as Ast.PropertyAccessExpression).name;
  // (`rows[rows.length] = account`: the checker says any of `rows` there too.)
  if (text === 'length') return true;
  return parent.parent.kind === k.CallExpression && (text === 'push' || text === 'unshift');
}

/** The values lists written in an argument hold (`[['a', account]]`). */
function leavesOf(mod: ModuleAnalysis, argument: Ast.Node): readonly Ast.Node[] {
  const list = skipOuter(mod, argument);
  if (list.kind !== mod.kind.ArrayLiteralExpression) return [];
  return (list as Ast.ArrayLiteralExpression).elements.flatMap((each) => {
    const below = leavesOf(mod, each);
    return below.length || each.kind === mod.kind.SpreadElement ? below : [each];
  });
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
  if (node?.kind === k.NewExpression && child.pos !== (node as Ast.NewExpression).expression.pos) {
    // `new Card(account)`: the class's own functions have it, as what its constructor keeps.
    const made = declarationOf(mod, skipOuter(mod, (node as Ast.NewExpression).expression));
    if (made?.kind === k.ClassDeclaration && !isExternalPath(made.getSourceFile().fileName)) return made;
  }
  if (node?.kind === k.CallExpression && child.pos !== (node as Ast.CallExpression).expression.pos) place = (node as Ast.CallExpression).expression;
  else if (node && isAssignment(mod, node)) place = node.left;
  // (`w: Pictured = account` of a class: as `this.w = account`.)
  else if (node?.kind === k.PropertyDeclaration) return node.parent;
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
const NOTHING_HELD = ['StringLiteral', 'NoSubstitutionTemplateLiteral', 'TemplateExpression', 'NumericLiteral', 'TrueKeyword', 'FalseKeyword', 'NullKeyword',
  'JsxElement', 'JsxSelfClosingElement', 'JsxFragment', 'PrefixUnaryExpression', 'TypeOfExpression', 'VoidExpression'] as const satisfies readonly (keyof typeof Ast.SyntaxKind)[];

function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}
