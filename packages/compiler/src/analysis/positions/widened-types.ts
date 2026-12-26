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
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { callbacksIn } from '../callbacks/bound-callbacks.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { functionsCalled } from '../callbacks/function-values.ts';
import { isExternalPath } from '../builtins.ts';
import { isFnNode, skipOuter } from '../syntax-helpers.ts';
import { declarationOf, prefetchTypes, rootOf, typeAt } from '../checker-access.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { tagComponent } from '../spreads/returned-items.ts';

/** A value in a function's body handed to a place with a type of its own. */
export interface HandedOn {
  /** The type of the value. */
  readonly from: Sync.Type;
  /** The type of the place, asked only of values that can hold the data. */
  to(): Sync.Type | undefined;
  /** The functions of the project the place is in, or the value is. */
  into(): readonly FnNode[];
  /** What keeps the value for other functions, where the place is in none (see `keptIn`). */
  kept(): Ast.Node | undefined;
  /** Whether it is what the function itself returns. */
  readonly returned: boolean;
}

/** By the id of a type, the types its values are handed on to that name more fields of the schema (see `widenedTypes`). */
export type Widened = ReadonlyMap<number, readonly Sync.Type[]>;

/** How far below a value its members are compared with those of the place (`{ page: { account } }`). */
const DEPTH = 4;

/** The values handed on in the body of a function of this module, whose types the checker is asked in one request. */
export function handedOn(mod: ModuleAnalysis, fn: FnNode): readonly HandedOn[] {
  const id = keyOf(fn);
  const known = mod.handedOnIn.get(id);
  if (known) return known;
  const k = mod.kind;
  const found: { value: Ast.Node; to: () => Sync.Type | undefined; into: () => readonly FnNode[]; kept: () => Ast.Node | undefined; returned: boolean }[] = [];
  const none = (): readonly FnNode[] => [];
  const contextual = (node: Ast.Node) => () => mod.checker.getContextualType(node as Ast.Expression);
  const add = (value: Ast.Node | undefined, to?: () => Sync.Type | undefined, into = none, returned = false) => {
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
    });
    // `{ ...account }` made for the place: the spread hands its members on.
    if (plain.kind === k.ObjectLiteralExpression) {
      for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) add((property as Ast.SpreadAssignment).expression, to ?? contextual(value), into);
      }
    }
  };
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.CallExpression || node.kind === k.NewExpression) {
      const call = node as Ast.CallExpression;
      const into = () => functionsCalled(mod, call.expression).fns;
      for (const argument of call.arguments ?? []) if (argument.kind !== k.SpreadElement) add(argument, undefined, into);
    } else if (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) {
      const element = node as Ast.JsxOpeningLikeElement;
      const tag = element.tagName;
      if (!(tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text))) {
        const into = () => {
          const component = tagComponent(mod, element);
          return component.fn && !component.packaged ? [component.fn] : functionsCalled(mod, tag).fns;
        };
        for (const attribute of element.attributes.properties) {
          if (attribute.kind === k.JsxSpreadAttribute) {
            add((attribute as Ast.JsxSpreadAttribute).expression, contextual(element.attributes), into);
          } else {
            const value = (attribute as Ast.JsxAttribute).initializer;
            if (value?.kind === k.JsxExpression) add((value as Ast.JsxExpression).expression, undefined, into);
          }
        }
      }
    } else if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).type) {
      const declaration = node as Ast.VariableDeclaration;
      add(declaration.initializer, () => typeAt(mod, declaration.name));
    } else if (node.kind === k.ReturnStatement) add((node as Ast.ReturnStatement).expression, undefined, none, ownReturn(node));
    else if (node.kind === k.ArrowFunction && (node as Ast.ArrowFunction).body.kind !== k.Block) add((node as Ast.ArrowFunction).body, undefined, none, node === fn);
    else if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken) {
      const assignment = node as Ast.BinaryExpression;
      add(assignment.right, () => typeAt(mod, assignment.left));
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
  prefetchTypes(mod, found.map((each) => each.value));
  const kept = found.map(({ value, to, into, kept: keeps, returned }) => ({ from: typeAt(mod, value), to: once(to), into: once(into), kept: once(keeps), returned }));
  // What `widenedTypes` asks of each value's type first, in one round trip.
  mod.facts.prefetchInputs(kept.map((each) => each.from));
  mod.handedOnIn.set(id, kept);
  return kept;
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
const NOTHING_HELD = ['StringLiteral', 'NoSubstitutionTemplateLiteral', 'TemplateExpression', 'NumericLiteral', 'TrueKeyword', 'FalseKeyword', 'NullKeyword',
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
  // handed to a place typed so (`{ slug, name }` to `{ slug }`, handed on to `{ slug, imageUrl }`).
  const held = new Map<number, Set<number>>();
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
      held.set(member.id, new Set([member.id]));
      names.set(member.id, namesOf(member));
      if (depth >= DEPTH) continue;
      for (const each of mod.facts.typesOfSymbols(properties)) hold(each, depth + 1);
    }
  };
  hold(type, 0);
  if (!held.size) return { widened: undefined, returned: false };

  /** Whether a value of the type is the data, or holds it: itself, an item of it, a member of an object made of it, what a function takes. */
  const holds = (given: Sync.Type, depth: number): boolean => membersOf(given).some((member) => {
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
  const wider = new Map<number, Sync.Type[]>();
  let grown = false;
  /** Compares a value's type with its place's, member by member: where the place names a field the value's type does not, it is kept. */
  const compare = (from: Sync.Type, to: Sync.Type, depth: number): void => {
    for (const given of membersOf(from)) {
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
          for (const root of into ? from : []) {
            if (into!.has(root)) continue;
            into!.add(root);
            grown = true;
            if (at.some((property) => !names.get(root)!.has(property.name) && mod.schema.isFieldName(property.name))) wider.set(root, [...(wider.get(root) ?? []), place]);
          }
        }
        if (depth >= DEPTH || at.length > 60) continue;
        const own = names.get(given.id) ?? namesOf(given);
        for (const property of at) {
          if (!own.has(property.name)) continue;
          const has = mod.facts.propertyType(given, property.name);
          const wants = mod.facts.propertyType(place, property.name);
          if (has && wants && has.id !== wants.id) compare(has, wants, depth + 1);
        }
      }
    }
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
        if (!functions) keep(each.kept());
        const to = each.to();
        if (!to) continue;
        compare(each.from, to, 0);
        if (functions && !mod.facts.callSignaturesOf(withoutNullish(mod, to)).some((signature) =>
          signature.parameters.some((_, index) => holds(mod.facts.parameterType(signature, index), 0)))) continue;
        for (const into of each.into()) reach(into);
      }
    }
  }
  return { widened: wider.size ? wider : undefined, returned: !origin && fns.some(returnsHeld) };
}
