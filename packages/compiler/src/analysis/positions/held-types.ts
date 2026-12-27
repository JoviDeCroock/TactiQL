/**
 * The types whose values may be the data `widenedTypes` follows, and what it asks of a type: whether a value of it is the
 * data or holds it, whether anything in it is typed any or is a function.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Sync } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { signaturesIn } from '../callbacks/functions-in-types.ts';
import { ELEMENT } from '../analyze-tables.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { handedOn, NONE_OVER, type HandedOn } from './handed-on.ts';

/** How far below a value its members are compared with those of the place (`{ page: { account } }`). */
export const DEPTH = 4;

/** As `DEPTH`, for the members of an object that is itself data of the schema. */
const DATA_DEPTH = 2;

/** The types held, none at first, with what adds one (`hold`) and what asks. */
export function heldTypes(mod: ModuleAnalysis) {
  const { TypeFlags, SymbolFlags } = mod.host.backend.sync;
  const membersOf = (given: Sync.Type): Sync.Type[] => {
    const bare = withoutNullish(mod, constraintOf(mod, given));
    const each = bare.flags & TypeFlags.Union ? [...(bare as Sync.UnionOrIntersectionType).getTypes()] : [bare];
    return each.filter((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)));
  };
  const plain = (member: Sync.Type) => !mod.facts.isList(member) && !mod.facts.direct(member).length && !mod.facts.callSignaturesOf(member).length;
  /**
   * The properties of a type data may be in: of one with many (props that extend an element's), those the project declares.
   * None of an object of a library, an element or a map, with members by the dozen: no props or options object of the project.
   */
  const propertiesOf = (member: Sync.Type): readonly Sync.Symbol[] => {
    const properties = mod.facts.mayHold(mod.checker.getPropertiesOfType(member));
    return properties.length > 60 ? [] : properties;
  };
  /** The names of a type's properties. */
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

  // The types of data at a place that says nothing of it (`account: unknown`, `object`): a value typed so may be any of them.
  const loose = new Map<number, Sync.Type>();
  // The same for a type parameter that says nothing (`T` of `run<T>(shows: ((item: T) => string)[], item: T)`): by its id, the
  // types of the data handed to a place typed so.
  const filled = new Map<number, Map<number, Sync.Type>>();
  let fillings = 0;
  const parameterOf = (given: Sync.Type): Sync.Type | undefined => {
    const bare = withoutNullish(mod, given);
    return bare.flags & TypeFlags.TypeParameter && !membersOf(bare).length ? bare : undefined;
  };
  /** Adds data of a type to a type parameter: whether it was not there. */
  const fill = (parameter: Sync.Type, given: Sync.Type): boolean => {
    let into = filled.get(parameter.id);
    if (!into) filled.set(parameter.id, (into = new Map()));
    if (into.has(given.id)) return false;
    into.set(given.id, given);
    fillings++;
    return true;
  };
  /** The types a value may be of: of one typed loosely, or by a type parameter, those of the data handed there. */
  const valuesOf = (given: Sync.Type): readonly Sync.Type[] => {
    if (loose.size && isLoose(given)) return [...loose.values()];
    const parameter = fillings ? parameterOf(given) : undefined;
    return parameter ? [...(filled.get(parameter.id)?.values() ?? [])] : membersOf(given);
  };
  const isLoose = (given: Sync.Type): boolean => {
    if (given.flags & TypeFlags.Unknown) return true;
    const bare = withoutNullish(mod, constraintOf(mod, given));
    if (bare.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
    return !!(bare.flags & TypeFlags.Object) && plain(bare) && !mod.checker.getPropertiesOfType(bare).length;
  };

  const typenames = new Map<number, ReadonlySet<unknown> | undefined>();
  /** The names of the schema's types a type says it is one of (`__typename?: 'User' | 'Bot'`). */
  const typenamesOf = (given: Sync.Type): ReadonlySet<unknown> | undefined => {
    if (typenames.has(given.id)) return typenames.get(given.id);
    // (Most types have none: seen in their properties, which are known, before the checker is asked for its type.)
    const typename = mod.checker.getPropertiesOfType(given).some((property) => property.name === '__typename') ? mod.facts.propertyType(given, '__typename') : undefined;
    const own = typename && withoutNullish(mod, typename);
    const each = !own ? [] : own.flags & TypeFlags.Union ? (own as Sync.UnionOrIntersectionType).getTypes() : [own];
    const names = each.length && each.every((name) => !!(name.flags & TypeFlags.StringLiteral)) ? new Set(each.map((name) => (name as Sync.LiteralType).value)) : undefined;
    typenames.set(given.id, names);
    return names;
  };
  /** The types whose members were asked for, at the least depth they were met at. */
  const asked = new Map<number, number>();
  /**
   * What `holds` and `below` ask of the types below these, a level at a time: a few round trips for each level, not a few
   * for each type. It decides nothing. `into` picks the members of a level it goes below: none where the answer is there.
   */
  const askEach = (roots: readonly Sync.Type[], from: number, into: (members: readonly Sync.Type[], level: readonly Sync.Type[]) => readonly Sync.Type[]): void => {
    let level = roots;
    for (let depth = from; level.length && depth <= DEPTH; depth++) {
      const next: Sync.Type[] = [];
      // (The items of a list are on its own level.)
      for (let lists = 0, each = level; each.length && lists <= DEPTH; lists++) {
        mod.facts.prefetchConstraints(each);
        const unions = each.map((type) => constraintOf(mod, type)).filter((type) => type.flags & TypeFlags.Union) as Sync.UnionOrIntersectionType[];
        if (unions.length > 1) mod.host.batch(unions.map((type) => type.getTypes.gen()));
        const met = [...new Map(each.flatMap(membersOf).map((member) => [member.id, member])).values()].filter((member) => (asked.get(member.id) ?? Infinity) > depth);
        mod.facts.prefetchInputs(met);
        const members = into(met, each);
        if (met.length && !members.length) return;
        for (const member of members) asked.set(member.id, depth);
        const inside = members.filter((member) => !mod.facts.direct(member).length);
        const items = inside.filter((member) => mod.facts.isList(member));
        mod.facts.prefetchArguments(items);
        const objects = inside.filter((member) => !mod.facts.isList(member) && !mod.facts.callSignaturesOf(member).length);
        if (objects.length) {
          const properties = mod.facts.propertiesOfTypes(objects);
          const named = objects.filter((_, index) => properties[index]!.some((property) => property.name === '__typename'));
          mod.facts.prefetchMember(named, '__typename');
          const holding = objects.filter((member) => depth < (typenamesOf(member) ? DATA_DEPTH : DEPTH)).flatMap((member) => propertiesOf(member).filter((property) => !(property.flags & SymbolFlags.Method)));
          if (holding.length) next.push(...mod.facts.typesOfSymbols(holding));
        }
        each = items.flatMap((member) => listItemTypes(mod, member));
      }
      level = next;
    }
  };
  /** For one type, as far as the level with one the question is answered by (`ends`). */
  const askBelow = (root: Sync.Type, depth: number, ends: (type: Sync.Type) => boolean): void => {
    if ((asked.get(root.id) ?? Infinity) <= depth) return;
    askEach([root], depth, (members, level) => (members.some((member) => member !== root && ends(member)) || level.some((type) => type.flags & TypeFlags.Any && ends(type)) ? [] : members));
  };
  /** What `holds` will ask of each of these values, for all of them together. */
  const askHeld = (given: readonly Sync.Type[]): void => {
    if (given.length > 1) askEach(given, 0, (members) => members.filter((member) => !held.has(member.id)));
  };
  /** What `holds` found, for as long as no type is held that was not. */
  const found = new Map<string, boolean>();
  let foundOf = 0;
  /** Whether a value of the type is the data, or holds it: itself, an item of it, a member of an object made of it, what a function takes. */
  const holds = (given: Sync.Type, depth: number, lists = 0): boolean => {
    if (loose.size > 0 && isLoose(given)) return true;
    if (fillings && filled.has(parameterOf(given)?.id ?? -1)) return true;
    if (foundOf !== held.size + loose.size + fillings) {
      found.clear();
      foundOf = held.size + loose.size + fillings;
    }
    return membersOf(given).some((member) => {
      if (held.has(member.id)) return true;
      const id = `${member.id}:${depth}:${lists}`;
      let known = found.get(id);
      if (known === undefined) {
        askBelow(member, depth, (each) => held.has(each.id));
        found.set(id, (known = holdsBelow(member, depth, lists)));
      }
      return known;
    });
  };
  const holdsBelow = (member: Sync.Type, depth: number, lists: number): boolean => {
    if (mod.facts.direct(member).length) return false;
    // (A list of lists has an end, but one of itself, `type Tree = Tree[]`.)
    if (mod.facts.isList(member)) return lists < DEPTH && listItemTypes(mod, member).some((item) => holds(item, depth, lists + 1));
    // (An object of the schema, `{ __typename: 'Expense', payee: { account } }`, is data of its own, not one made to hand this on.)
    if (depth >= (typenamesOf(member) ? DATA_DEPTH : DEPTH) || mod.facts.callSignaturesOf(member).length) return false;
    const properties = propertiesOf(member).filter((property) => !(property.flags & SymbolFlags.Method));
    if (!properties.length) return false;
    return mod.facts.typesOfSymbols(properties).some((each) => holds(each, depth + 1));
  };
  /** Whether a type, or one below it down to `DEPTH`, is of a kind: found once for a type at each depth. */
  const below = (is: (given: Sync.Type) => boolean, methods: boolean): (given: Sync.Type, depth: number) => boolean => {
    const known = new Map<string, boolean>();
    const ask = (given: Sync.Type, depth: number): boolean => {
      if (is(given)) return true;
      if (depth > DEPTH) return false;
      const id = `${given.id}:${depth}`;
      let answer = known.get(id);
      if (answer === undefined) {
        known.set(id, false);
        answer = membersOf(given).some((member) => {
          if (is(member)) return true;
          askBelow(member, depth, is);
          if (mod.facts.isList(member)) return listItemTypes(mod, member).some((item) => ask(item, depth + 1));
          if (mod.facts.direct(member).length || mod.facts.callSignaturesOf(member).length) return false;
          const all = propertiesOf(member);
          const properties = all.filter((property) => !(property.flags & SymbolFlags.Method));
          if (properties.length < all.length && methods) return true;
          if (!properties.length) return false;
          return mod.facts.typesOfSymbols(properties).some((each) => ask(each, depth + 1));
        });
        known.set(id, answer);
      }
      return answer;
    };
    return ask;
  };
  const hasAny = below((given) => !!(given.flags & TypeFlags.Any), false);
  const hasFunction = below((given) => mod.facts.callSignaturesOf(given).length > 0, true);
  /** Whether a value of the type has functions in it that take the data (the `cell` of `ColumnDef<Row>[]`). */
  const runsWithHeld = (given: Sync.Type): boolean =>
    signaturesIn(mod, given).some((signature) => signature.parameters.some((_, index) => holds(mod.facts.parameterType(signature, index), 0)));
  /** Whether two members of unions are of other types of the schema: no value is both. */
  const otherType = (given: Sync.Type, place: Sync.Type): boolean => {
    const [one, other] = [typenamesOf(given), typenamesOf(place)];
    return !!one && !!other && ![...one].some((name) => other.has(name));
  };
  /** What a function hands on, in whichever file it is. */
  const handedOnOf = (fn: FnNode) => (fn.getSourceFile().fileName === mod.file ? handedOn(mod, fn) : mod.host.handedOnFor(fn));
  /** Of those, what is not its parameter, with what `holds` asks of each asked for all of them together. */
  const ownHandedOn = (fn: FnNode): readonly HandedOn[] => {
    const own = handedOnOf(fn).filter((each) => each.parameter === undefined);
    askHeld(own.map((each) => each.from));
    return own;
  };
  /** The part of a value that is handed on: all of it, its items, a member. */
  const partOf = ({ from, part }: HandedOn): readonly Sync.Type[] => {
    if (!part) return [from];
    if (part === 'items') return listItemTypes(mod, from);
    return membersOf(from).flatMap((member) => mod.facts.propertyType(member, part.member) ?? []);
  };
  /**
   * Where in a value of a type the data may be: itself, an item of a list, or a member down to `DEPTH`. What stands behind a type
   * that says nothing is looked into once (`through`): an object put there may have members that say as little.
   */
  const placesIn = (given: Sync.Type, path: readonly string[], items: boolean, through: 'objects' | 'data' | 'none' = 'objects'): { path: readonly string[]; items: boolean; id: number }[] => {
    if (loose.size && isLoose(given)) {
      if (through === 'none') return [];
      return [...loose].flatMap(([id, type]) => (held.has(id) ? [{ path, items, id }] : through === 'objects' ? placesIn(type, path, items, 'data') : []));
    }
    return valuesOf(given).flatMap((member) => {
      if (held.has(member.id)) return [{ path, items, id: member.id }];
      if (mod.facts.direct(member).length || mod.facts.callSignaturesOf(member).length) return [];
      if (path.length >= 2 * DEPTH) return [];
      if (mod.facts.isList(member)) return listItemTypes(mod, member).flatMap((item) => placesIn(item, items ? [...path, ELEMENT] : path, true, through));
      if (items) return placesIn(member, [...path, ELEMENT], false, through);
      const properties = propertiesOf(member);
      const types = mod.facts.typesOfSymbols(properties);
      return properties.flatMap((property, index) => (types[index] && holds(types[index], Math.min(path.length, DEPTH)) ? placesIn(types[index], [...path, property.name], false, through) : []));
    });
  };
  /** Whether a function a value typed `T` may be handed to can take what `T` stands for: others of the kind are for other data. */
  const takesOne = (fn: FnNode, { index, prop }: NonNullable<HandedOn['at']>, values: readonly Sync.Type[]): boolean => handedOnOf(fn).every((own) => {
    if (own.parameter !== index) return true;
    const takes = prop === undefined ? own.from : mod.facts.propertyType(withoutNullish(mod, own.from), prop);
    return !takes || !membersOf(takes).length || !!parameterOf(takes) || values.some((each) => mod.checker.isTypeAssignableTo(each, takes) || mod.checker.isTypeAssignableTo(takes, each));
  });
  return { handedOnOf, ownHandedOn, partOf, placesIn, takesOne, propertiesOf, held, types, names, loose, hold, holds, isLoose, parameterOf, fill, valuesOf, membersOf, plain, namesOf, hasAny, hasFunction, runsWithHeld, otherType };
}
