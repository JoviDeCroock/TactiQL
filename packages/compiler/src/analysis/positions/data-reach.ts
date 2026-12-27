/**
 * Whether schema data can be found below a type at all, asked before the type is compared with that of a place member by
 * member (`erasedDataPath`). That comparison follows each pair of types on a path of its own: a thousand types a codegen
 * writes for another client are a path a thousand deep, and a package whose generic types name one another (zod's
 * `ZodOptional<ZodNullable<...>>`) has more paths than can be followed. Here each type is looked at once.
 */
import type { Sync } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { primitiveType } from '../module/captures.ts';
import { libraryType, outOfSight } from '../writes/opaque-calls.ts';

/** `unknown`: no type below it is one of schema data, but some say nothing of what they hold (`unknown`, `object`). */
export type DataReach = 'nothing' | 'unknown' | 'data';

/** How many instances of a generic type of the project are looked into: one that grows (`Tree<T>` with a `next: Tree<T[]>`) has no end. */
const INSTANCES = 32;
/** How many types are looked at before the answer is that there may be data. */
const LIMIT = 20_000;

/**
 * What the members, items, results and type arguments below `root` may hold. Of a generic type of a package or the
 * language, the first instance is looked into, and the type arguments of each: what else another instance holds is made of
 * those. An argument may come back in any place, so of a function given as one its parameters are looked at too.
 */
export function dataReach(mod: ModuleAnalysis, root: Sync.Type): DataReach {
  const { facts } = mod;
  const known = facts.dataReaches.get(root.id);
  if (known) return known;
  const { TypeFlags, IndexKind } = mod.host.backend.sync;
  const seen = new Set<string>();
  const visited: number[] = [];
  const instances = new Map<number, number>();
  let unknown = false;
  let level: { type: Sync.Type; argument: boolean }[] = [{ type: root, argument: false }];
  const data = (): DataReach => {
    facts.dataReaches.set(root.id, 'data');
    return 'data';
  };
  while (level.length) {
    const next: typeof level = [];
    const push = (types: readonly (Sync.Type | undefined)[], argument: boolean): void => {
      for (const type of types) if (type) next.push({ type, argument });
    };
    const unions = [...new Set(level.map((each) => each.type))].filter((type) => type.flags & TypeFlags.Union) as Sync.UnionOrIntersectionType[];
    if (unions.length) mod.host.batch(unions.map((type) => type.getTypes.gen()));
    facts.prefetchConstraints(level.map((each) => withoutNullish(mod, each.type)));
    const inside: { type: Sync.Type; argument: boolean }[] = [];
    for (const { type: given, argument } of level) {
      const type = constraintOf(mod, withoutNullish(mod, given));
      if ((given.flags | type.flags) & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) unknown = true;
      if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union)) || primitiveType(mod, type)) continue;
      const id = `${type.id}:${argument}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const before = facts.dataReaches.get(type.id);
      if (before === 'data' || seen.size > LIMIT) return data();
      if (before === 'unknown') unknown = true;
      if ((before || (unknown && facts.dataless.has(type.id))) && !argument) continue;
      if (!argument) visited.push(type.id);
      if (type.flags & TypeFlags.Union) push((type as Sync.UnionOrIntersectionType).getTypes(), argument);
      else inside.push({ type, argument });
    }
    facts.prefetchInputs(inside.map((each) => each.type));
    facts.prefetchCarried(inside.map((each) => each.type));
    const open: { type: Sync.Type; argument: boolean }[] = [];
    const calls: { signature: Sync.Signature; argument: boolean }[] = [];
    const lists = inside.filter(({ type }) => !mod.checker.isTupleType(type) && facts.isList(type));
    const items = new Map(lists.length ? mod.host.batch(lists.map(({ type }) => mod.checker.getIndexTypeOfType.gen(type, IndexKind.Number))).map((item, index) => [lists[index]!.type, item]) : []);
    const named = inside.filter(({ type }) => type.getAliasSymbol());
    if (named.length) mod.host.batch(named.map(({ type }) => type.getAliasTypeArguments.gen()));
    for (const each of inside) {
      const { type, argument } = each;
      if (facts.carried(type).length) return data();
      if (mod.checker.isTupleType(type)) {
        push(facts.typeArguments(type), argument);
        continue;
      }
      if (facts.isList(type)) {
        push([items.get(type)], argument);
        continue;
      }
      const alias = type.getAliasSymbol();
      const symbol = alias ?? type.getSymbol();
      if (symbol && (alias || !symbol.name.startsWith('__'))) {
        const parameters = alias ? type.getAliasTypeArguments() : facts.typeArguments(type);
        const library = libraryType(mod, symbol);
        const outside = library || outOfSight(mod, symbol.declarations);
        if (outside) push(parameters, true);
        if (library) {
          // (A function `bind` made has a signature of the language's, and the project's results.)
          calls.push(...facts.callSignaturesOf(type).map((signature) => ({ signature, argument })));
          continue;
        }
        const count = (instances.get(symbol.id) ?? 0) + 1;
        instances.set(symbol.id, count);
        if (parameters.length && count > 1) {
          if (outside) continue;
          if (count > INSTANCES) return data();
        }
        if (outside) {
          // (Its own functions take what it is made of: its arguments, looked at above.)
          open.push({ type, argument: false });
          continue;
        }
      }
      open.push(each);
    }
    const members = !open.length ? [] : mod.host.batch<readonly Sync.Symbol[] | readonly Sync.IndexInfo[]>(open.flatMap(({ type }) => [type.getProperties.gen(), type.getIndexInfos.gen()]));
    facts.typesOfSymbols((members.filter((_, index) => index % 2 === 0) as (readonly Sync.Symbol[])[]).flat());
    open.forEach(({ type, argument }, index) => {
      push(facts.typesOfSymbols(members[index * 2] as readonly Sync.Symbol[]), argument);
      push((members[index * 2 + 1] as readonly Sync.IndexInfo[]).map((info) => info.valueType), argument);
      calls.push(...facts.callSignaturesOf(type).map((signature) => ({ signature, argument })));
    });
    const results = calls.length ? mod.host.batch(calls.map(({ signature }) => mod.checker.getReturnTypeOfSignature.gen(signature))) : [];
    calls.forEach(({ argument }, index) => push([results[index]], argument));
    const taken = calls.filter((each) => each.argument).flatMap(({ signature }) => signature.parameters.map((_, at) => mod.checker.getParameterType.gen(signature, at)));
    if (taken.length) push(mod.host.batch(taken), true);
    level = next;
  }
  const reach: DataReach = unknown ? 'unknown' : 'nothing';
  // (What says nothing of what it holds may be beside a type, not below it: of each type looked at, only that it reaches no data.)
  for (const id of visited) {
    if (unknown) facts.dataless.add(id);
    else facts.dataReaches.set(id, reach);
  }
  facts.dataReaches.set(root.id, reach);
  return reach;
}
