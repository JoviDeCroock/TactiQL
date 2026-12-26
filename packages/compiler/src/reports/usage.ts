/**
 * What an app fetches of a schema, for the API's owner (`tactiql usage`): each field its operations fetch with the reads
 * in the code that make them, the fields of the types it fetches that nothing fetches, and the deprecated fields it
 * fetches. Made from the operations of a whole check and the reads `fieldReads` indexes (once per snapshot), so it
 * costs one check: the documents are walked without the checker.
 *
 * What it cannot see is said, not counted: the places schema data goes where the compiler cannot follow it (a library
 * typed any, TACTIQL1352; `JSON.stringify` of it whole, TACTIQL1351; a read it lost) may read any field of their types.
 */
import { isInterfaceType, isObjectType, parse, TypeInfo, visit, visitWithTypeInfo } from 'graphql';
import type { Compiler } from '../compiler/compiler.ts';
import { isTestModule } from '../project/config.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { nearestTypeNames } from '../shared/nearest-names.ts';
import { compareNames } from '../shared/compare-names.ts';
import { allFieldReads, type FieldRead } from './reads.ts';

/** A field the app's operations fetch. */
export interface FieldUsage {
  type: string;
  field: string;
  /** Reads written in the code (not in tests) that select it, and the modules they are in. */
  reads: number;
  modules: number;
  /** The operations (not of tests) that fetch it, by name. */
  operations: string[];
  /** Fetched with no read in the code because it is a key field of its type (`keyFields`, `keys`). */
  key?: true;
  /** The schema's reason, when it is deprecated. */
  deprecated?: string;
}

/** A field of a type the app fetches that none of its operations fetches. */
export interface UnusedField {
  type: string;
  field: string;
  deprecated?: string;
  /** The places that could read it unseen (`notKnown`, by index), when there are. */
  mayBeReadAt?: number[];
}

/** A deprecated field the app fetches, with every read of it. */
export interface DeprecatedUsage {
  type: string;
  field: string;
  reason: string;
  reads: { file: string; line: number; column: number; text: string }[];
  operations: string[];
  key?: true;
}

/** A place schema data goes where the compiler cannot follow what is read of it. */
export interface NotKnownSite {
  file: string;
  line: number;
  column: number;
  text: string;
  /** The diagnostic there, and its first sentence. */
  code: string;
  message: string;
  /** The schema types whose fields it may read. */
  types: string[];
  /** A value the code writes into the cache that the compiler refused (`tactiql impact`): it may write the types' fields. */
  writes?: true;
}

export interface SchemaUsage {
  /** The types the report covers: those asked for, or every type the operations fetch a field of. */
  types: string[];
  fetched: FieldUsage[];
  unused: UnusedField[];
  deprecated: DeprecatedUsage[];
  notKnown: NotKnownSite[];
}

/** A type name the schema does not have, with the nearest it has. */
export class UnknownType extends Error {
  readonly nearest: readonly string[];
  constructor(message: string, nearest: readonly string[]) {
    super(message);
    this.name = 'UnknownType';
    this.nearest = nearest;
  }
}

const firstSentence = (message: string) => /^[\s\S]*?[.!?](?=\s|$)/.exec(message)?.[0] ?? message;
const byCoordinate = <T extends { type: string; field: string }>(a: T, b: T) => compareNames(a.type, b.type) || compareNames(a.field, b.field);

/**
 * Where schema data goes that the compiler cannot follow, outside tests: each lost read, and each place data is handed
 * whole (TACTIQL1351) or to a library typed any (TACTIQL1352), with the schema types whose fields it may read.
 */
export function notKnownSites(compiler: Compiler, diagnostics: readonly Diagnostic[], index: ReadonlyMap<string, readonly FieldRead[]> = allFieldReads(compiler)): NotKnownSite[] {
  const isTest = (file: string) => isTestModule(compiler.config, file);
  const notKnown: NotKnownSite[] = [];
  const losing = new Set<string>([codes.wholeRead, codes.libraryAny]);
  for (const diagnostic of diagnostics) {
    if (!losing.has(diagnostic.code) || isTest(diagnostic.file)) continue;
    const analysis = compiler.analyze(diagnostic.file);
    const text = analysis?.sourceText.slice(diagnostic.start, diagnostic.end) ?? '';
    notKnown.push({ file: diagnostic.file, line: diagnostic.line, column: diagnostic.column, text, code: diagnostic.code, message: firstSentence(diagnostic.message), types: [...(analysis?.carriedTypesAt(diagnostic.start, diagnostic.end) ?? [])].sort() });
  }
  const errorsOf = new Map<string, Diagnostic[]>();
  for (const diagnostic of diagnostics) if (diagnostic.severity === 'error') (errorsOf.get(diagnostic.file) ?? errorsOf.set(diagnostic.file, []).get(diagnostic.file)!).push(diagnostic);
  for (const reads of index.values()) {
    for (const read of reads) {
      if (read.kind !== 'untraced' || isTest(read.file)) continue;
      const error = errorsOf.get(read.file)?.find((each) => each.start <= read.start && each.end >= read.start) ?? errorsOf.get(read.file)?.find((each) => each.line === read.line);
      notKnown.push({ file: read.file, line: read.line, column: read.column, text: read.text, code: error?.code ?? '', message: error ? firstSentence(error.message) : 'The compiler lost the data before this read: tactiql why on it says where.', types: [read.on] });
    }
  }
  return notKnown.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column));
}

/**
 * What the app fetches of the schema (see the module's comment), for the given types or every type its operations
 * fetch a field of. Throws `UnknownType` for a type the schema does not have.
 */
export function schemaUsage(compiler: Compiler, only?: readonly string[]): SchemaUsage {
  const schema = compiler.schema.schema;
  for (const name of only ?? []) {
    const type = schema.getType(name);
    if (!type || !(isObjectType(type) || isInterfaceType(type))) {
      const candidates = Object.values(schema.getTypeMap()).filter((each) => (isObjectType(each) || isInterfaceType(each)) && !each.name.startsWith('__')).map((each) => each.name);
      const nearest = nearestTypeNames(name, candidates);
      throw new UnknownType(`The schema has no object type or interface "${name}"${nearest.length ? `. Did you mean "${nearest[0]}"?` : '.'}`, nearest);
    }
  }
  const index = allFieldReads(compiler);
  const checked = compiler.check();
  const isTest = (file: string) => isTestModule(compiler.config, file);

  // What each operation's document selects, by the type it is selected on.
  const fetchedBy = new Map<string, Set<string>>();
  for (const operation of checked.operations) {
    if (operation.test) continue;
    const info = new TypeInfo(schema);
    visit(parse(operation.document), visitWithTypeInfo(info, {
      Field(node) {
        const parent = info.getParentType();
        if (!parent || node.name.value.startsWith('__')) return;
        const key = `${parent.name}.${node.name.value}`;
        (fetchedBy.get(key) ?? fetchedBy.set(key, new Set()).get(key)!).add(operation.name);
      },
    }));
  }

  // A field of an object type is fetched where it is selected on the type or on an interface it implements; one of an
  // interface, where it is selected on it or on a type implementing it.
  const related = (type: string): string[] => {
    const named = schema.getType(type);
    if (isObjectType(named)) return named.getInterfaces().map((each) => each.name);
    if (isInterfaceType(named)) return [...schema.getImplementations(named).objects, ...schema.getImplementations(named).interfaces].map((each) => each.name);
    return [];
  };
  // The types the operations select a field on, and those an interface of them may be.
  const touched = new Set([...fetchedBy.keys()].map((key) => key.slice(0, key.indexOf('.'))));
  for (const type of [...touched]) if (isInterfaceType(schema.getType(type))) for (const each of related(type)) touched.add(each);
  const types = (only ? [...only] : [...touched]).sort();
  const keyFieldsOf = (type: string): readonly string[] => compiler.config.keys[type] ?? compiler.config.keyFields;

  const notKnown = notKnownSites(compiler, checked.diagnostics, index);

  const fetched: FieldUsage[] = [];
  const deprecated: DeprecatedUsage[] = [];
  const unused: UnusedField[] = [];
  for (const type of types) {
    const named = schema.getType(type);
    if (!isObjectType(named) && !isInterfaceType(named)) continue;
    for (const definition of Object.values(named.getFields())) {
      const field = definition.name;
      const keys = [type, ...related(type)].map((each) => `${each}.${field}`);
      const operations = [...new Set(keys.flatMap((key) => [...(fetchedBy.get(key) ?? [])]))].sort();
      const reason = definition.deprecationReason ?? undefined;
      if (!operations.length) {
        const sites = notKnown.flatMap((site, at) => (site.types.includes(type) || site.types.some((each) => related(type).includes(each)) ? [at] : []));
        unused.push({ type, field, ...(reason !== undefined ? { deprecated: reason } : {}), ...(sites.length ? { mayBeReadAt: sites } : {}) });
        continue;
      }
      const seen = new Set<string>();
      const reads = keys.flatMap((key) => index.get(key) ?? []).filter((read) => {
        const id = `${read.file}:${read.start}`;
        if (read.kind === 'untraced' || isTest(read.file) || seen.has(id)) return false;
        seen.add(id);
        return true;
      }).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.at - b.at));
      const isKey = !reads.length && keyFieldsOf(type).includes(field);
      fetched.push({ type, field, reads: reads.length, modules: new Set(reads.map((read) => read.file)).size, operations, ...(isKey ? { key: true as const } : {}), ...(reason !== undefined ? { deprecated: reason } : {}) });
      if (reason !== undefined) {
        deprecated.push({ type, field, reason, reads: reads.map((read) => ({ file: read.file, line: read.line, column: read.column, text: read.text })), operations, ...(isKey ? { key: true as const } : {}) });
      }
    }
  }
  return { types, fetched: fetched.sort(byCoordinate), unused: unused.sort(byCoordinate), deprecated: deprecated.sort(byCoordinate), notKnown };
}
