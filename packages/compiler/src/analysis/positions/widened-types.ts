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
import { withoutNullish } from '../callbacks/expected-types.ts';
import { isExternalPath } from '../builtins.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { isFnNode } from '../syntax-helpers.ts';
import { ELEMENT } from '../analyze-tables.ts';
import { NONE_OVER, type HandedOn, type LetOut, type Walk } from './handed-on.ts';
import { DEPTH, heldTypes } from './held-types.ts';
import { primitiveType } from '../module/captures.ts';

/** A type values are handed on to, and the names of it that are written there over what they hold (see `HandedOn.over`). */
interface WiderType {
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

/** Where data starts at a place of a type. */
export interface Start {
  /** The functions of the project the place is in. */
  readonly fns: readonly FnNode[];
  /** The function that hands the data there, whose callers are given what it returns: the only one of `fns` where that is no function's. */
  readonly around: FnNode | undefined;
  /** What keeps the data, where the place is in no function (see `keptIn`). */
  readonly kept: Ast.Node | undefined;
  /** The parameter of `fns` that takes the data as any, where the type they are called by names its fields. */
  readonly at?: number | undefined;
}

/**
 * For data handed to a place typed `type`: by the id of `type` and of each type below it, the types its values are handed
 * on to that name a field of the schema it does not. Undefined where there is none.
 */
export function widenedTypes(mod: ModuleAnalysis, type: Sync.Type, { fns, around, kept, at }: Start): Widened | undefined {
  const inside = !around || fns.some((fn) => same(fn, around));
  // (What a type parameter of the function stands for is in the call: `show<Known>(account)` of `show<T>(item: T)`.)
  const queue = !inside && fns.some((fn) => isGeneric(mod, fn)) ? [...fns, around] : fns;
  const id = `${type.id}:${queue.map(keyOf).join(',')}:${inside && around ? keyOf(around) : ''}:${kept ? keyOf(kept) : ''}:${at ?? ''}`;
  let known = mod.widened.get(id);
  if (!known) mod.widened.set(id, (known = findWidened(mod, type, queue, inside ? around : undefined, kept, at)));
  if (inside || !known.returned) return known.widened;
  // What it is handed to gives it back (`image(known(account))`): the function that hands it there may hand that on.
  const back = `${id}:${keyOf(around)}`;
  let given = mod.widened.get(back);
  if (!given) mod.widened.set(back, (given = findWidened(mod, type, [...fns, around], around, kept, at)));
  return given.widened;
}

/** Whether a function has type parameters, or is in a class or a function that has. */
function isGeneric(mod: ModuleAnalysis, fn: FnNode): boolean {
  const k = mod.kind;
  for (let at: Ast.Node | undefined = fn; at; at = at.parent) {
    if ((isFnNode(mod, at) || at.kind === k.ClassDeclaration || at.kind === k.ClassExpression) && (at as Ast.ClassDeclaration).typeParameters?.length) return true;
  }
  return false;
}

/** The generic functions of the project a value is handed to, and what the place is typed, where that may hold the data. */
function genericPlace(mod: ModuleAnalysis, each: HandedOn, holds: (type: Sync.Type, depth: number) => boolean): { to?: Sync.Type; fns: readonly FnNode[] } {
  const typed = (): Sync.Type | undefined => {
    const to = each.to();
    return to && holds(to, 0) ? to : undefined;
  };
  // (Where the functions are searched for in the whole program, what the place is typed is asked first.)
  if (each.searched() && !typed()) return { fns: [] };
  const fns = each.into().filter((fn) => !isExternalPath(fn.getSourceFile().fileName) && isGeneric(mod, fn));
  const to = fns.length ? typed() : undefined;
  return { to, fns: to ? fns : [] };
}

/** `origin` is the function of `fns` the data is made in: what it returns goes to its callers. */
function findWidened(mod: ModuleAnalysis, type: Sync.Type, fns: readonly FnNode[], origin: FnNode | undefined, kept: Ast.Node | undefined, at: number | undefined): { widened: Widened | undefined; returned: boolean } {
  const { TypeFlags } = mod.host.backend.sync;
  const queue = fns.filter((fn) => !!fn.body && !isExternalPath(fn.getSourceFile().fileName));
  if (!queue.length && !kept) return { widened: undefined, returned: false };
  const { propertiesOf, held, types, names, loose, hold, holds, isLoose, partOf, placesIn, takesOne, handedOnOf, ownHandedOn, parameterOf, fill, valuesOf, membersOf, plain, namesOf, hasAny, hasFunction, runsWithHeld, otherType } = heldTypes(mod);
  hold(type, 0);
  if (!held.size) return { widened: undefined, returned: false };
  const out = new Map<number, Set<LetOut>>();
  const handed = new Set<string>();
  const letOutBy = (walk: Walk, from: Sync.Type, at: readonly string[]): void => {
    // (The members of a union have the data at the same places: each place once, with the types it is of.)
    const places = new Map<string, { path: readonly string[]; items: boolean; ids: Set<number> }>();
    for (const { path, items, id } of placesIn(from, at, false)) {
      const key = `${path.join('.')}:${items}`;
      const place = places.get(key);
      if (place) place.ids.add(id);
      else places.set(key, { path, items, ids: new Set([id]) });
    }
    for (const { path, items, ids } of places.values()) {
      const found = walk(path, items);
      for (const id of ids) {
        for (const root of held.get(id)?.keys() ?? []) {
          let all = out.get(root);
          if (!all) out.set(root, (all = new Set()));
          all.add(found);
        }
      }
    }
  };
  const letOut = (each: HandedOn): void => {
    const walk = each.out;
    if (walk) letOutBy(walk, each.from, []);
  };
  let grown = false;
  /** The types `compare` compared in this round, by how far below the value. */
  const compared = new Map<string, number>();
  /** The parameters `handOver` compared in this round. */
  const handedOver = new Set<string>();
  /** A function handed to a place that runs it: what the place declares for each parameter, and what the function types it as. */
  const handOver = (each: HandedOn, to: Sync.Type): void => {
    for (const signature of mod.facts.callSignaturesOf(withoutNullish(mod, to))) {
      for (const fn of each.given()) {
        for (const own of handedOnOf(fn)) {
          if (own.parameter === undefined || own.parameter >= signature.parameters.length) continue;
          const handed = mod.facts.parameterType(signature, own.parameter);
          const id = `${keyOf(fn)}:${own.parameter}:${handed.id}`;
          if (handedOver.has(id) || !holds(handed, 0)) continue;
          handedOver.add(id);
          if (own.from.flags & TypeFlags.Any) letOut({ ...own, from: handed });
          else compare(handed, own.from, 0, NONE_OVER, hasAny(own.from, 0) ? own : undefined);
        }
      }
    }
  };
  /** Compares a value's type with its place's, member by member: the place holds what the value does, but for what is written over it. */
  const compare = (from: Sync.Type, to: Sync.Type, depth: number, over = NONE_OVER, each?: HandedOn, path: readonly string[] = []): void => {
    const values = valuesOf(from);
    // (A member of the place typed any, of a value that is the data or holds it: let out there.)
    if (path.length && to.flags & TypeFlags.Any) {
      if (each && holds(from, 0) && each.inside) letOutBy(each.inside, from, path);
      return;
    }
    // (Neither the data nor what runs with it: nothing of the value is handed on.)
    if (!holds(from, 0) && !hasFunction(from, depth)) return;
    if (isLoose(to)) {
      for (const given of values) {
        // (An object made there that holds the data, too: `show({ account })` of `show(value: unknown)`.)
        if (loose.has(given.id) || !(held.has(given.id) || (each?.made() && !path.length && placesIn(given, [], false, 'none').length))) continue;
        loose.set(given.id, given);
        grown = true;
      }
      return;
    }
    const parameter = parameterOf(to);
    if (parameter) {
      for (const given of values) if (held.has(given.id) && fill(parameter, given)) grown = true;
      return;
    }
    for (const given of values) {
      for (const place of membersOf(to)) {
        if (given.id === place.id || path.length > 3 * DEPTH || otherType(given, place)) continue;
        if (!each && !over.size) {
          // (Once in a round, unless this is nearer the value than it was: large unions reach the same pairs by many members.)
          const pair = `${given.id}:${place.id}`;
          if ((compared.get(pair) ?? Infinity) <= depth) continue;
          compared.set(pair, depth);
        }
        if (mod.facts.isList(given) || mod.facts.isList(place)) {
          if (mod.facts.isList(given) && mod.facts.isList(place)) for (const item of listItemTypes(mod, given)) for (const at of listItemTypes(mod, place)) compare(item, at, depth, NONE_OVER, each && hasAny(at, depth) && holds(item, 0) ? each : undefined, [...path, ELEMENT]);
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
        const at = propertiesOf(place);
        const from = held.get(given.id);
        if (from) {
          hold(place, 0);
          const into = held.get(place.id);
          for (const [root, before] of into ? from : []) {
            const known = into!.get(root);
            // (Nothing was written over it on another way here: nor by all of them.)
            if (known && !known.size) continue;
            const written = before.size || over.size ? new Set([...before, ...over].filter((name) => !known || known.has(name))) : NONE_OVER;
            if (known?.size === written.size) continue;
            into!.set(root, written);
            grown = true;
          }
        }
        if (depth >= DEPTH) continue;
        const own = names.get(given.id) ?? namesOf(given);
        const both = at.filter((property) => own.has(property.name) && !over.has(property.name));
        mod.facts.prefetchPropertyTypes(both, given, place);
        for (const property of both) {
          const has = mod.facts.propertyType(given, property.name);
          const wants = mod.facts.propertyType(place, property.name);
          if (!has || !wants || has.id === wants.id) continue;
          // (Where data is let out is asked of members that hold it alone.)
          if (each && hasAny(wants, depth + 1) && holds(has, 0)) compare(has, wants, depth + 1, NONE_OVER, each, [...path, property.name]);
          else if (each?.parameter === undefined) compare(has, wants, depth + 1);
        }
      }
    }
  };

  /** A value handed to a function the callee may be, at what that function's own parameter declares there. */
  const handTo = (each: HandedOn, fn: FnNode, { index, prop }: NonNullable<HandedOn['at']>): void => {
    for (const own of handedOnOf(fn)) {
      if (own.parameter !== index) continue;
      const takes = prop === undefined ? own.from : mod.facts.propertyType(withoutNullish(mod, own.from), prop);
      if (!takes) continue;
      if (prop === undefined && takes.flags & TypeFlags.Any) letOut({ ...own, from: each.from });
      else compare(each.from, takes, 0, each.over, takes.flags & TypeFlags.Any || hasAny(takes, 0) ? own : undefined, prop === undefined ? [] : [prop]);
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
  /** Whether the data is of its own type in a function, `Account`, until a place there names less of it. */
  const starts = (fn: FnNode): boolean => queue.some((each) => same(each, fn)) || origins.some((each) => same(each.fn, fn));
  /** Whether an object is made of primitives, and is no schema data: `{ id: '1' }`. */
  const flat = (type: Sync.Type): boolean => !mod.facts.isList(type) && !mod.facts.carried(type).length && !mod.facts.callSignaturesOf(type).length &&
    propertiesOf(type).length > 0 && mod.facts.typesOfSymbols(propertiesOf(type)).every((member) => primitiveType(mod, member));
  /** `bus.emit(query.account)` of `emit(item: T)`: what the place there is typed, `Known`, is what `T` stands for in the function. */
  const handGeneric = (each: HandedOn): void => {
    // (What is handed no data, `{ id: '1' }`, has no function's declaration read for it.)
    if (!each.at || !membersOf(each.from).length || flat(each.from)) return;
    const { to, fns } = genericPlace(mod, each, holds);
    for (const fn of fns) {
      handed.add(keyOf(fn));
      reach(fn);
      handTo({ ...each, from: to! }, fn, each.at);
    }
  };
  const keeping: Ast.Node[] = [];
  const keep = (declaration: Ast.Node | undefined): void => {
    if (!declaration || keeping.some((each) => same(each, declaration))) return;
    keeping.push(declaration);
    grown = true;
    for (const fn of mod.host.functionsNaming(declaration)) originate(fn);
  };
  /** Whether a type is one of the data's, or a function's that gives it (`return () => known`). */
  const gives = (given: Sync.Type | undefined): boolean => !!given && (holds(given, 0) ||
    mod.facts.callSignaturesOf(withoutNullish(mod, given)).some((signature) => holds(mod.checker.getReturnTypeOfSignature(signature), 0)));
  const returnsHeld = (fn: FnNode): boolean => !isExternalPath(fn.getSourceFile().fileName) &&
    handedOnOf(fn).some((each) => each.returned && membersOf(each.from).length > 0 && (gives(each.from) || gives(each.to())));
  for (const fn of queue) reach(fn);
  if (at !== undefined) for (const fn of queue) for (const own of handedOnOf(fn)) if (own.parameter === at) letOut({ ...own, from: type });
  if (origin) originate(origin);
  keep(kept);
  while (grown) {
    grown = false;
    handedOver.clear();
    compared.clear();
    for (const each of [...origins]) {
      if (each.asked || !returnsHeld(each.fn)) continue;
      each.asked = true;
      for (const fn of mod.host.functionsNaming(each.fn)) originate(fn);
    }
    for (const fn of [...reached]) {
      for (const each of ownHandedOn(fn)) {
        const functions = mod.facts.callSignaturesOf(withoutNullish(mod, each.from)).length > 0;
        // `useTable({ data, columns })`: the functions in the columns are run with the data by code that has both. (One of the project calls them itself.)
        if (!functions && each.at && runsWithHeld(each.from) && !each.into().length) {
          for (const into of each.held()) {
            handed.add(keyOf(into));
            reach(into);
          }
        }
        if (!functions && !holds(each.from, 0)) {
          if (starts(fn)) handGeneric(each);
          continue;
        }
        const to = each.to();
        if (!functions) {
          keep(each.kept());
          letOut(each);
        }
        for (const more of each.also()) {
          // (`let w: any; for (w of accounts)`.)
          if (each.part === 'items' && each.inside && more.flags & TypeFlags.Any) letOutBy(each.inside, each.from, []);
          for (const from of partOf(each)) compare(from, more, 0, each.over);
        }
        if (functions && to) handOver(each, to);
        if (to) compare(each.from, to, 0, each.over, each);
        else if (!each.also().length) continue;
        if (functions && !(to ? mod.facts.callSignaturesOf(withoutNullish(mod, to)) : []).some((signature) =>
          signature.parameters.some((_, index) => holds(mod.facts.parameterType(signature, index), 0)))) continue;
        const filled = parameterOf(each.from) ? valuesOf(each.from) : [];
        for (const into of each.into()) {
          if (filled.length && each.at && !takesOne(into, each.at, filled)) continue;
          handed.add(keyOf(into));
          reach(into);
          // (Called by a type written apart from it: what it takes itself may name more of the data, or let it out as any.)
          if (each.at && !functions && to && !(to.flags & TypeFlags.Any)) handTo(each, into, each.at);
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
  return { widened: wider.size || out.size ? { types: wider, out: new Map([...out].map(([id, all]) => [id, [...all]])), handed } : undefined, returned: !origin && fns.some(returnsHeld) };
}
