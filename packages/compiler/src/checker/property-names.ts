/** The property names a value of a type may hold, at any depth: what a read of it depends on. */
import type { Backend, Sync } from './backend.ts';
import type { PropertyNames, TypeFacts } from './facts.ts';

/** What one type holds directly: its property names, and the types of what they hold. */
interface OwnNames {
  readonly names: readonly string[];
  readonly index: boolean;
  readonly any: boolean;
  readonly children: readonly Sync.Type[];
}

/** Types visited for one answer before the compiler gives up and says any name. */
const MAX_NAMED_TYPES = 2000;

export class DeepNames {
  private readonly backend: Backend;
  private readonly api: Sync.API;
  private readonly checker: Sync.Checker;
  private readonly facts: TypeFacts;
  private readonly own = new Map<number, OwnNames>();
  private readonly deep = new Map<number, PropertyNames>();

  constructor(backend: Backend, api: Sync.API, checker: Sync.Checker, facts: TypeFacts) {
    this.backend = backend;
    this.api = api;
    this.checker = checker;
    this.facts = facts;
  }

  /**
   * Every property name a value of this type may hold, at any depth: what a write must
   * not touch for the value to stay as it was. A list holds `index` and `length`; an
   * index signature, `any`, `unknown` or a type parameter may hold any name.
   */
  of(type: Sync.Type): PropertyNames {
    const known = this.deep.get(type.id);
    if (known) return known;
    const names = new Set<string>();
    let index = false;
    let any = false;
    const seen = new Set<number>([type.id]);
    const queue: Sync.Type[] = [type];
    while (queue.length && !any) {
      if (seen.size > MAX_NAMED_TYPES) {
        any = true;
        break;
      }
      const next = queue.pop()!;
      if (queue.length && !this.own.has(next.id)) this.prefetch([next, ...queue]);
      const own = this.namesOf(next);
      for (const name of own.names) names.add(name);
      index ||= own.index;
      any ||= own.any;
      for (const child of own.children) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        queue.push(child);
      }
    }
    const out: PropertyNames = { names, ...(index ? { index } : {}), ...(any ? { any } : {}) };
    this.deep.set(type.id, out);
    return out;
  }

  /** What `namesOf` asks of each of these types, in a few round trips for all of them. It decides nothing. */
  private prefetch(types: readonly Sync.Type[]): void {
    const { TypeFlags } = this.backend.sync;
    const missing = types.filter((type) => !this.own.has(type.id));
    const mixed = missing.filter((type) => type.flags & (TypeFlags.Union | TypeFlags.Intersection)) as Sync.UnionOrIntersectionType[];
    if (mixed.length > 1) this.api.batch(...mixed.map((type) => type.getTypes.gen()));
    const objects = missing.filter((type) => type.flags & TypeFlags.Object);
    if (objects.length < 2) return;
    this.facts.prefetchArrays(objects);
    this.facts.prefetchArguments(objects.filter((type) => this.facts.isList(type)));
    const records = objects.filter((type) => !this.facts.isList(type));
    if (records.length < 2) return;
    this.api.batch(...records.map((type) => this.checker.getIndexInfosOfType.gen(type)));
    const closed = records.filter((type) => !this.checker.getIndexInfosOfType(type).length);
    if (closed.length) this.facts.typesOfSymbols(this.facts.propertiesOfTypes(closed).flat());
  }

  private namesOf(type: Sync.Type): OwnNames {
    let own = this.own.get(type.id);
    if (own) return own;
    const { TypeFlags, ObjectFlags } = this.backend.sync;
    const loose = TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.NonPrimitive |
      TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution;
    if (type.flags & loose) own = { names: [], index: false, any: true, children: [] };
    else if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      own = { names: [], index: false, any: false, children: (type as Sync.UnionOrIntersectionType).getTypes() };
    } else if (!(type.flags & TypeFlags.Object)) own = { names: [], index: false, any: false, children: [] };
    else if (this.facts.isList(type)) {
      const reference = (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference;
      own = { names: ['length'], index: true, any: false, children: reference ? this.facts.typeArguments(type) : [] };
    } else if (this.checker.getIndexInfosOfType(type).length) own = { names: [], index: false, any: true, children: [] };
    else {
      const properties = this.checker.getPropertiesOfType(type);
      own = { names: properties.map((property) => property.name), index: false, any: false, children: properties.length ? this.facts.typesOfSymbols(properties) : [] };
    }
    this.own.set(type.id, own);
    return own;
  }
}
