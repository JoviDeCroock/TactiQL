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

/** A type looked at, as itself or as a type argument, and those it was found below. */
interface Looked { type: Sync.Type; argument: boolean; above: Looked[]; skipped?: true }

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
  const seen = new Map<string, Looked>();
  /** Of each generic type, how many instances were met and the first, which is looked into. */
  const instances = new Map<number, { count: number; first: Looked }>();
  // (Where what says nothing of what it holds was found: what is above it is `unknown` too.)
  const vague: Looked[] = [];
  let level: { type: Sync.Type; argument: boolean; above?: Looked }[] = [{ type: root, argument: false }];
  const keep = (id: number, reach: DataReach): DataReach => {
    facts.dataReaches.set(id, reach);
    return reach;
  };
  while (level.length) {
    const next: typeof level = [];
    const push = (types: readonly (Sync.Type | undefined)[], argument: boolean, above: Looked): void => {
      for (const type of types) if (type) next.push({ type, argument, above });
    };
    const unions = [...new Set(level.map((each) => each.type))].filter((type) => type.flags & TypeFlags.Union) as Sync.UnionOrIntersectionType[];
    if (unions.length) mod.host.batch(unions.map((type) => type.getTypes.gen()));
    facts.prefetchConstraints(level.map((each) => withoutNullish(mod, each.type)));
    const inside: Looked[] = [];
    for (const { type: given, argument, above } of level) {
      const type = constraintOf(mod, withoutNullish(mod, given));
      const says = !((given.flags | type.flags) & (TypeFlags.Unknown | TypeFlags.NonPrimitive));
      if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union)) || primitiveType(mod, type)) {
        if (!says) {
          if (!above) return keep(root.id, 'unknown');
          vague.push(above);
        }
        continue;
      }
      const id = `${type.id}:${argument}`;
      const met = seen.get(id);
      if (met) {
        if (above) met.above.push(above);
        if (!says) vague.push(met);
        continue;
      }
      const looked: Looked = { type, argument, above: above ? [above] : [] };
      seen.set(id, looked);
      if (!says) vague.push(looked);
      const before = facts.dataReaches.get(type.id);
      if (before === 'data' || seen.size > LIMIT) return keep(root.id, 'data');
      if (before === 'unknown') vague.push(looked);
      if (before && !argument) continue;
      if (type.flags & TypeFlags.Union) push((type as Sync.UnionOrIntersectionType).getTypes(), argument, looked);
      else inside.push(looked);
    }
    facts.prefetchInputs(inside.map((each) => each.type));
    facts.prefetchCarried(inside.map((each) => each.type));
    const open: { type: Sync.Type; argument: boolean; looked: Looked }[] = [];
    const calls: { signature: Sync.Signature; argument: boolean; looked: Looked }[] = [];
    const lists = inside.filter(({ type }) => !mod.checker.isTupleType(type) && facts.isList(type));
    const items = new Map(lists.length ? mod.host.batch(lists.map(({ type }) => mod.checker.getIndexTypeOfType.gen(type, IndexKind.Number))).map((item, index) => [lists[index]!.type, item]) : []);
    const named = inside.filter(({ type }) => type.getAliasSymbol());
    if (named.length) mod.host.batch(named.map(({ type }) => type.getAliasTypeArguments.gen()));
    for (const each of inside) {
      const { type, argument } = each;
      if (facts.carried(type).length) return keep(root.id, 'data');
      if (mod.checker.isTupleType(type)) {
        push(facts.typeArguments(type), argument, each);
        continue;
      }
      if (facts.isList(type)) {
        push([items.get(type)], argument, each);
        continue;
      }
      const alias = type.getAliasSymbol();
      const symbol = alias ?? type.getSymbol();
      if (symbol && (alias || !symbol.name.startsWith('__'))) {
        const parameters = alias ? type.getAliasTypeArguments() : facts.typeArguments(type);
        const library = libraryType(mod, symbol);
        const outside = library || outOfSight(mod, symbol.declarations);
        if (outside) push(parameters, true, each);
        if (library) {
          // (A function `bind` made has a signature of the language's, and the project's results.)
          calls.push(...facts.callSignaturesOf(type).map((signature) => ({ signature, argument, looked: each })));
          continue;
        }
        const instance = instances.get(symbol.id) ?? { count: 0, first: each };
        instances.set(symbol.id, instance);
        instance.count++;
        if (parameters.length && instance.count > 1) {
          if (outside) {
            // (It holds what the first does, and its arguments.)
            each.skipped = true;
            instance.first.above.push(each);
            continue;
          }
          if (instance.count > INSTANCES) return keep(root.id, 'data');
        }
        if (outside) {
          // (Its own functions take what it is made of: its arguments, looked at above.)
          open.push({ type, argument: false, looked: each });
          continue;
        }
      }
      open.push({ type, argument, looked: each });
    }
    const members = !open.length ? [] : mod.host.batch<readonly Sync.Symbol[] | readonly Sync.IndexInfo[]>(open.flatMap(({ type }) => [type.getProperties.gen(), type.getIndexInfos.gen()]));
    facts.typesOfSymbols((members.filter((_, index) => index % 2 === 0) as (readonly Sync.Symbol[])[]).flat());
    open.forEach(({ type, argument, looked }, index) => {
      push(facts.typesOfSymbols(members[index * 2] as readonly Sync.Symbol[]), argument, looked);
      push((members[index * 2 + 1] as readonly Sync.IndexInfo[]).map((info) => info.valueType), argument, looked);
      calls.push(...facts.callSignaturesOf(type).map((signature) => ({ signature, argument, looked })));
    });
    const results = calls.length ? mod.host.batch(calls.map(({ signature }) => mod.checker.getReturnTypeOfSignature.gen(signature))) : [];
    calls.forEach(({ argument, looked }, index) => push([results[index]], argument, looked));
    const taken = calls.filter((each) => each.argument).flatMap(({ signature, looked }) => signature.parameters.map((_, at) => ({ signature, at, looked })));
    const parameters = taken.length ? mod.host.batch(taken.map(({ signature, at }) => mod.checker.getParameterType.gen(signature, at))) : [];
    taken.forEach(({ looked }, index) => push([parameters[index]], true, looked));
    level = next;
  }
  // Each type looked at has its answer too, so that no other walk goes below it again: what says nothing of what it holds is
  // below those above it, not below those beside it.
  const unknown = new Set<Looked>();
  for (let each = vague.pop(); each; each = vague.pop()) {
    if (unknown.has(each)) continue;
    unknown.add(each);
    vague.push(...each.above);
  }
  for (const looked of seen.values()) if (!looked.argument && (!looked.skipped || !unknown.size)) keep(looked.type.id, unknown.has(looked) ? 'unknown' : 'nothing');
  return facts.dataReaches.get(root.id) ?? keep(root.id, unknown.size ? 'unknown' : 'nothing');
}
