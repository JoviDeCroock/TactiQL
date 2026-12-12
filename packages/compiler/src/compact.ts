/**
 * Compact artifacts. At an interface or union position an artifact names every type the position
 * can be in `typenames`, `reads`, `open`, `nullable`, a feed's `keys` and a mutation's `entities`:
 * 300 types on a schema of GitHub's size, each with the same entry. A compact artifact writes each
 * entry once for the types that share it, and each set of types once per module (a list the
 * module's artifacts point at by index). The runtime expands a field the first time it is read
 * (`compactArtifact` in `@tactiql/runtime`).
 *
 * The encoding knows where a field names its type (a key, a key's `|<type>` suffix, a string's
 * first word), never what an entry holds: types are grouped by the equality of their entries,
 * and a type whose entry differs from its group's is in a group of its own. Before an artifact is
 * written compact, `expandField` gives back each field and it must equal what it replaces (see
 * `compactArtifact`); otherwise that field is written as it was.
 */

/** A set of types: names, indexes into the module's lists of types, and `!<name>` for a name a list has that the set has not. */
export type TypeSet = (string | number)[];

/** A field written compact. */
export type CompactField =
  /** `typenames`: the names, sorted. */
  | ['s', TypeSet]
  /** `reads`, `entities`, `keys`: an entry per type, by the type's name, sorted. */
  | ['r', [TypeSet, unknown][]]
  /**
   * `nullable`: entries by `<path>|<type>`, a type's entries by path; and the entries of no type.
   * In an entry, an object of members (`{ '|<type>': shape }`) is `{ '|': [[types, shape], …] }`.
   */
  | ['k', [TypeSet, Record<string, unknown>][], Record<string, unknown>]
  /** `open`: strings whose first word names a type, written with `$` for it, by type, in their order. */
  | ['t', [TypeSet, string[]][]];

/**
 * The bytes the compactable fields of an artifact must reach before it is written compact. Below
 * it an artifact stays as it is: readable in compiled code, and the import and the expansion
 * cost more than they save. `TACTIQL_COMPACT_THRESHOLD` sets it (0: every field that expands back, shorter or not).
 */
export const COMPACT_THRESHOLD = 2048;

function threshold(): number {
  const set = typeof process === 'object' ? process.env.TACTIQL_COMPACT_THRESHOLD : undefined;
  return set !== undefined && set !== '' && Number.isFinite(Number(set)) ? Number(set) : COMPACT_THRESHOLD;
}

/** The fields compacted, and how each names its type. */
const FIELDS = { typenames: 's', reads: 'r', entities: 'r', keys: 'r', nullable: 'k', open: 't' } as const;

/** A set of types smaller than this is written by its names, not as a list of the module. */
const LISTED = 4;

/** The lists of types of one module, each written once (`$tactiqlTypes`). */
export class TypeLists {
  readonly lists: string[][] = [];
  private readonly members: Set<string>[] = [];

  /** A copy, to try an artifact on. */
  copy(): TypeLists {
    const copy = new TypeLists();
    for (const list of this.lists) copy.add(list);
    return copy;
  }

  /** Takes the lists a trial added. */
  adopt(trial: TypeLists): void {
    for (const list of trial.lists.slice(this.lists.length)) this.add(list);
  }

  private add(types: readonly string[]): number {
    this.lists.push([...types]);
    this.members.push(new Set(types));
    return this.lists.length - 1;
  }

  /**
   * The set of these types (sorted names): its names, a list of the module, or a list with a few
   * names more and a few less (`!<name>`: a GraphQL name never starts with `!`), whichever is shortest.
   */
  setOf(types: readonly string[]): TypeSet {
    if (types.length < LISTED) return [...types];
    const wanted = new Set(types);
    let best: TypeSet | undefined;
    let cost = JSON.stringify(types).length + 2;
    for (let at = 0; at < this.lists.length; at++) {
      const list = this.members[at]!;
      const more = types.filter((type) => !list.has(type));
      const less = this.lists[at]!.filter((type) => !wanted.has(type)).map((type) => `!${type}`);
      const set: TypeSet = [at, ...more, ...less];
      const length = JSON.stringify(set).length;
      if (length < cost) [best, cost] = [set, length];
    }
    return best ?? [this.add(types)];
  }
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The key an object of members is written under in a `nullable` entry: a type's name is never empty. */
const MEMBERS = '|';

/**
 * A `nullable` entry with each object in it whose keys are all `|<type>` (a shape per member)
 * written as one entry per group of members. An object is encoded once per field (`seen`, by its text).
 */
function nested(value: unknown, lists: TypeLists, seen: Map<string, unknown>): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const id = JSON.stringify(value);
  if (seen.has(id)) return seen.get(id);
  const entries = Object.entries(value);
  const members = entries.length > 0 && entries.every(([key]) => key.length > 1 && key.startsWith('|'));
  const out = members
    ? { [MEMBERS]: grouped(new Map(entries.map(([key, each]) => [key.slice(1), nested(each, lists, seen)])), lists) }
    : Object.fromEntries(entries.map(([key, each]) => [key, nested(each, lists, seen)]));
  seen.set(id, out);
  return out;
}

/** A `nullable` entry as it was (see `nested`). */
function unnested(value: unknown, lists: readonly (readonly string[])[]): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const entries = Object.entries(value);
  if (entries.length === 1 && entries[0]![0] === MEMBERS && Array.isArray(entries[0]![1])) {
    const members: [string, unknown][] = [];
    for (const [set, shape] of entries[0]![1] as [TypeSet, unknown][]) {
      const each = unnested(shape, lists);
      for (const type of typesOf(set, lists)) members.push([`|${type}`, each]);
    }
    return Object.fromEntries(members.sort((a, b) => byName(a[0], b[0])));
  }
  return Object.fromEntries(entries.map(([key, each]) => [key, unnested(each, lists)]));
}

/** Each type's entry, grouped by equality; the groups and their types sorted. */
function grouped<T>(entries: Map<string, T>, lists: TypeLists): [TypeSet, T][] {
  const groups = new Map<string, { value: T; types: string[] }>();
  for (const [type, value] of entries) {
    const id = JSON.stringify(value);
    let group = groups.get(id);
    if (!group) groups.set(id, (group = { value, types: [] }));
    group.types.push(type);
  }
  // The largest first: the lists they add are the ones the smaller groups are written against.
  return [...groups.values()].sort((a, b) => b.types.length - a.types.length)
    .map((group) => [lists.setOf(group.types.sort(byName)), group.value] as [TypeSet, T]);
}

/** A field as written compact, or undefined when it is not one this module compacts. */
function encode(name: keyof typeof FIELDS, value: unknown, lists: TypeLists): CompactField | undefined {
  switch (FIELDS[name]) {
    case 's':
      return Array.isArray(value) ? ['s', lists.setOf([...(value as string[])].sort(byName))] : undefined;
    case 'r':
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
      return ['r', grouped(new Map(Object.entries(value)), lists)];
    case 'k': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
      const byType = new Map<string, Record<string, unknown>>();
      const rest: Record<string, unknown> = {};
      const seen = new Map<string, unknown>();
      for (const [key, entry] of Object.entries(value)) {
        const bar = key.lastIndexOf('|');
        if (bar === -1) {
          rest[key] = nested(entry, lists, seen);
          continue;
        }
        const type = key.slice(bar + 1);
        let own = byType.get(type);
        if (!own) byType.set(type, (own = {}));
        own[key.slice(0, bar)] = nested(entry, lists, seen);
      }
      return ['k', grouped(byType, lists), rest];
    }
    case 't': {
      if (!Array.isArray(value)) return undefined;
      const byType = new Map<string, string[]>();
      for (const entry of value as unknown[]) {
        if (typeof entry !== 'string') return undefined;
        const word = /^\[([^\]]+)\]|^([^ ]+)/.exec(entry)!;
        const type = word[1] ?? word[2]!;
        if (type.includes('$')) return undefined;
        const template = word[1] !== undefined ? `[$]${entry.slice(word[0].length)}` : `$${entry.slice(word[0].length)}`;
        let own = byType.get(type);
        if (!own) byType.set(type, (own = []));
        own.push(template);
      }
      return ['t', grouped(byType, lists)];
    }
  }
}

/** The types of a set. */
function typesOf(set: TypeSet, lists: readonly (readonly string[])[]): string[] {
  const out = new Set<string>();
  for (const each of set) {
    if (typeof each === 'number') for (const type of lists[each]!) out.add(type);
    else if (!each.startsWith('!')) out.add(each);
  }
  for (const each of set) if (typeof each === 'string' && each.startsWith('!')) out.delete(each.slice(1));
  return [...out];
}

/** A compact field as the artifact had it (the runtime's `expandField` does the same). */
export function expandField(field: CompactField, lists: readonly (readonly string[])[]): unknown {
  switch (field[0]) {
    case 's':
      return typesOf(field[1], lists).sort(byName);
    case 'r': {
      const entries: [string, unknown][] = [];
      for (const [set, value] of field[1]) for (const type of typesOf(set, lists)) entries.push([type, value]);
      return Object.fromEntries(entries.sort((a, b) => byName(a[0], b[0])));
    }
    case 'k': {
      const entries: [string, unknown][] = Object.entries(field[2]).map(([path, value]) => [path, unnested(value, lists)]);
      for (const [set, byPath] of field[1]) {
        const types = typesOf(set, lists);
        for (const [path, value] of Object.entries(byPath)) {
          const each = unnested(value, lists);
          for (const type of types) entries.push([`${path}|${type}`, each]);
        }
      }
      return Object.fromEntries(entries.sort((a, b) => byName(a[0], b[0])));
    }
    case 't': {
      const entries: [string, string][] = [];
      for (const [set, templates] of field[1]) {
        for (const type of typesOf(set, lists)) for (const template of templates) entries.push([type, template.replace('$', type)]);
      }
      // A stable sort: a type's strings stay in their order.
      return entries.sort((a, b) => byName(a[0], b[0])).map(([, entry]) => entry);
    }
  }
}

/** JSON with object keys sorted: `nullable` is read by key, never in order. */
function sortedJSON(value: unknown): string {
  return JSON.stringify(value, (_, each: unknown) =>
    each && typeof each === 'object' && !Array.isArray(each) ? Object.fromEntries(Object.entries(each).sort((a, b) => byName(a[0], b[0]))) : each);
}

/** Whether a field expands to exactly what it replaces. */
function same(name: keyof typeof FIELDS, expanded: unknown, value: unknown): boolean {
  return FIELDS[name] === 'k' ? sortedJSON(expanded) === sortedJSON(value) : JSON.stringify(expanded) === JSON.stringify(value);
}

/**
 * An artifact's fields written compact, those that expand back to what they replace, when they
 * reach the threshold and come out shorter; undefined to write the artifact as it is. `lists`
 * gains the sets of types they point at.
 */
export function compactArtifact(artifact: Record<string, unknown>, lists: TypeLists, limit = threshold()): Record<string, CompactField> | undefined {
  const names = (Object.keys(FIELDS) as (keyof typeof FIELDS)[]).filter((name) => artifact[name] !== undefined);
  const bytes = names.reduce((sum, name) => sum + JSON.stringify(artifact[name]).length, 0);
  // At 0 or below, every field that expands back is written compact, shorter or not (the equivalence test).
  const force = limit <= 0;
  if (!names.length || (!force && bytes < limit)) return undefined;
  // Encoded against a copy of the lists: an artifact written as it is adds none.
  const trial = lists.copy();
  const out: Record<string, CompactField> = {};
  for (const name of names) {
    const field = encode(name, artifact[name], trial);
    if (field && same(name, expandField(field, trial.lists), artifact[name])) out[name] = field;
  }
  const compactBytes = Object.values(out).reduce((sum, field) => sum + JSON.stringify(field).length, 0);
  const replaced = Object.keys(out).reduce((sum, name) => sum + JSON.stringify(artifact[name]).length, 0);
  const added = trial.lists.slice(lists.lists.length).reduce((sum, list) => sum + JSON.stringify(list).length, 0);
  if (!Object.keys(out).length || (!force && compactBytes + added >= replaced)) return undefined;
  lists.adopt(trial);
  return out;
}

/**
 * An artifact as compiled code: `call(rest, compact, types)` when `compactArtifact` writes it
 * compact, its JSON otherwise. The pages artifact of each of its routes is written the same way,
 * on its own: a route's pages name the types of their positions as a feed's do.
 */
export function writeArtifact(artifact: Record<string, unknown>, lists: TypeLists, call: string, types: string): { code: string; compact: boolean } {
  const routes = artifact.routes as Record<string, unknown>[] | undefined;
  const pages = routes?.map((route) => writeArtifact(route.pages as Record<string, unknown>, lists, call, types));
  const compact = compactArtifact(artifact, lists);
  const rest = compact ? Object.fromEntries(Object.entries(artifact).filter(([name]) => !Object.hasOwn(compact, name))) : artifact;
  let code = JSON.stringify(rest);
  if (routes && pages?.some((each) => each.compact)) {
    // `routes` and a route's `pages` are written last (see `artifact` in compiler.ts): the order of keys stays.
    const route = (each: Record<string, unknown>, index: number) => {
      const { pages: _, ...others } = each;
      return `${JSON.stringify(others).slice(0, -1)},"pages":${pages[index]!.code}}`;
    };
    const { routes: _, ...others } = rest;
    code = `${JSON.stringify(others).slice(0, -1)},"routes":[${routes.map(route).join(',')}]}`;
  }
  return {
    code: compact ? `${call}(${code}, ${JSON.stringify(compact)}, ${types})` : code,
    compact: !!compact || !!pages?.some((each) => each.compact),
  };
}
