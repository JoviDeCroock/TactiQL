/**
 * Compact artifacts, as compiled code writes them for an operation whose interface and union
 * positions name many types (see the compiler's `compact.ts`): each field is expanded the first
 * time it is read, once, and is then a plain value of the artifact.
 */

/** A set of types: names, indexes into the module's lists of types, and `!<name>` for a name a list has that the set has not. */
type TypeSet = readonly (string | number)[];

/** A field written compact. */
export type CompactField =
  | readonly ['s', TypeSet]
  | readonly ['r', readonly (readonly [TypeSet, unknown])[]]
  | readonly ['k', readonly (readonly [TypeSet, Readonly<Record<string, unknown>>])[], Readonly<Record<string, unknown>>]
  | readonly ['t', readonly (readonly [TypeSet, readonly string[]])[]];

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The types of a set: its names and lists, less each `!<name>`. */
function typesOf(set: TypeSet, lists: readonly (readonly string[])[]): string[] {
  const out = new Set<string>();
  for (const each of set) {
    if (typeof each === 'number') for (const type of lists[each]!) out.add(type);
    else if (!each.startsWith('!')) out.add(each);
  }
  for (const each of set) if (typeof each === 'string' && each.startsWith('!')) out.delete(each.slice(1));
  return [...out];
}

/** A compact field as the artifact had it. */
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
      const entries: [string, unknown][] = Object.entries(field[2]);
      for (const [set, byPath] of field[1]) {
        const types = typesOf(set, lists);
        for (const [path, value] of Object.entries(byPath)) for (const type of types) entries.push([`${path}|${type}`, value]);
      }
      return Object.fromEntries(entries.sort((a, b) => byName(a[0], b[0])));
    }
    case 't': {
      const entries: [string, string][] = [];
      for (const [set, templates] of field[1]) {
        for (const type of typesOf(set, lists)) for (const template of templates) entries.push([type, template.replace('$', type)]);
      }
      return entries.sort((a, b) => byName(a[0], b[0])).map(([, entry]) => entry);
    }
  }
}

/**
 * An artifact with compact fields (compiled code calls it): each is a getter that expands the
 * field when it is first read and leaves the value in its place, the same object at every read.
 */
export function compactArtifact<T extends object>(artifact: T, fields: Readonly<Record<string, CompactField>>, lists: readonly (readonly string[])[]): T {
  for (const name of Object.keys(fields)) {
    Object.defineProperty(artifact, name, {
      configurable: true,
      enumerable: true,
      get(this: T) {
        const value = expandField(fields[name]!, lists);
        Object.defineProperty(this, name, { value, configurable: true, enumerable: true, writable: true });
        return value;
      },
    });
  }
  return artifact;
}
