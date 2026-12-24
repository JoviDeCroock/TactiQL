/**
 * The files generated beside the API: Graphcache's configuration and the test client.
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { minifyIntrospectionQuery } from '@urql/introspection';
import { coerceInputLiteral, getNamedType, getNullableType, introspectionFromSchema, isAbstractType, isEnumType, isInputObjectType, isInterfaceType, isListType, isObjectType, parse, TypeInfo, visit, visitWithTypeInfo, type GraphQLArgument, type GraphQLInputField, type GraphQLNamedType, type GraphQLObjectType } from 'graphql';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { keyFieldsOf } from '../analysis/optimistic.ts';
import type { SchemaModel } from './schema.ts';
import { hasDefault } from './schema-defaults.ts';

/** The package Graphcache comes in, and the first version with `possibleTypes`. */
export const GRAPHCACHE_PACKAGE = '@urql/exchange-graphcache';
const POSSIBLE_TYPES_SINCE = [8, 1, 0] as const;

export interface GraphcacheOptions {
  /** The `keyFields` config; empty when it is `false` (then no `keys`: Graphcache's own defaults). */
  keyFields: readonly string[];
  /** The `keys` config: a type's own key fields, or `null` for none (`() => null`). */
  keys?: Readonly<Record<string, readonly string[] | null>> | undefined;
  /** `graphcache: 'schema'`: add the minified introspection of the whole schema. */
  schema: boolean;
}

/**
 * A generated module next to the schema module: `src/graphql.ts` → `src/graphql.cache.ts`.
 * Its own file, so a project on the document cache never loads it: in a dev server
 * nothing is tree-shaken, and every module imports the schema module.
 */
export function companionPath(output: string, kind: 'cache' | 'testing'): string {
  const match = /\.([cm]?tsx?)$/.exec(output);
  const extension = match ? match[1]!.replace('x', '') : 'ts';
  return `${match ? output.slice(0, -match[0].length) : output}.${kind}.${extension}`;
}

/** Graphcache finds `id` and `_id` by itself: a type keyed by one of them alone needs no function. */
function graphcacheDefault(model: SchemaModel, type: string, keys: readonly string[]): boolean {
  if (keys.length !== 1) return false;
  if (keys[0] === 'id') return true;
  // `_id` only when there is no `id` for Graphcache to take first.
  return keys[0] === '_id' && !model.field(type, 'id');
}

/**
 * `graphql.cache.ts`: Graphcache's options that follow from the schema and the config,
 * spread into `cacheExchange({ ...graphcache, updates })`.
 *
 * - `possibleTypes`: each interface and union to its object types, so Graphcache matches
 *   fragments by the schema instead of guessing (it warns "Heuristic Fragment Matching").
 *   Unlike `schema`, it turns no partial results on.
 * - `keys`: what tactiql identifies an object by, for Graphcache. `() => null` for a type
 *   with no key field (Graphcache keeps it inside its parent instead of warning that it
 *   has no key); a function for a type whose key is not what Graphcache finds by itself.
 *   A key of one field is the value as a string (as Graphcache writes ids), as JSON when it
 *   is empty or starts with a quote (a falsy key is "no key" to Graphcache); several fields
 *   are their values as a JSON array, in the config's order, the runtime's own encoding.
 *   Null while one of them is missing.
 */
export function generateGraphcacheModule(model: SchemaModel, options: GraphcacheOptions): string {
  const roots = new Set([model.queryType, model.mutationType, model.subscriptionType]);
  const types = Object.values(model.schema.getTypeMap())
    .filter((type) => !type.name.startsWith('__'))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const possible = types.filter(isAbstractType)
    .map((type) => `    ${type.name}: [${model.possibleTypes(type.name).map((name) => `'${name}'`).join(', ')}],`);
  const keys: string[] = [];
  const keyless: string[] = [];
  // Keyless with no `id` or `_id`: Graphcache finds no key for them by itself, so `() => null` only stops its development warning.
  const unkeyed: string[] = [];
  let composite = false;
  // With `keyFields: false`, Graphcache's own defaults, except for the types `keys` names.
  const keyed = options.keyFields.length > 0;
  if (keyed || Object.keys(options.keys ?? {}).length) {
    for (const type of types) {
      if (!isObjectType(type) || roots.has(type.name) || (!keyed && !Object.hasOwn(options.keys!, type.name))) continue;
      const fields = keyFieldsOf(model, options.keyFields, type.name, options.keys);
      if (!fields.length) (model.field(type.name, 'id') || model.field(type.name, '_id') ? keyless : unkeyed).push(`  '${type.name}',`);
      else if (!graphcacheDefault(model, type.name, fields)) {
        composite = true;
        keys.push(`    ${type.name}: (data: Record<string, unknown>) => keyOf(data, [${fields.map((name) => `'${name}'`).join(', ')}]),`);
      }
    }
  }

  let out = '// Generated by tactiql from the schema and the config. Do not edit: `tactiql codegen` writes it again.\n';
  out += '//\n';
  out += "// import { normalizedCache } from '@tactiql/runtime/graphcache';\n";
  out += '// normalizedCache({ ...graphcache, updates });\n';
  out += '//\n';
  out += '// `updates`, `optimistic` and `resolvers` are the app\'s. Never a `relayPagination()` resolver on\n';
  out += '// a field that `startPages()` reads: it answers each page with every page merged.\n\n';
  if (composite) {
    out += '/**\n';
    out += ' * The key tactiql identifies an object by: one field as a string, several as a JSON array; null while\n';
    out += ' * one is missing. Never empty, which Graphcache takes for an object without a key: an empty string,\n';
    out += ' * or one that starts with a quote, is written as JSON (`""`), so distinct values stay distinct keys.\n';
    out += ' */\n';
    out += 'const keyOf = (data: Record<string, unknown>, fields: readonly string[]): string | null => {\n';
    out += '  const values = fields.map((field) => data[field]);\n';
    out += '  if (values.some((value) => value === undefined || value === null)) return null;\n';
    out += '  if (values.length > 1) return JSON.stringify(values);\n';
    out += "  const key = String(values[0]);\n";
    out += "  return key === '' || key.startsWith('\"') ? JSON.stringify(key) : key;\n";
    out += '};\n\n';
  }
  if (keyless.length) {
    out += '/**\n';
    out += ' * The object types with no key (none of the key fields, or `null` in the config\'s keys) that have an `id` or\n';
    out += ' * `_id`, which Graphcache would key them by: `() => null` in `keys` keeps each inside its parent, in every build.\n';
    out += ' */\n';
    out += `const keyless = [\n${keyless.join('\n')}\n];\n\n`;
  }
  if (unkeyed.length) {
    out += '// As the runtime checks for a development build.\n';
    out += 'declare const process: { env: { NODE_ENV?: string } };\n\n';
    out += '/**\n';
    out += ' * The object types with no key and no `id` or `_id`: Graphcache finds no key for them and\n';
    out += ' * keeps each inside its parent by itself. `() => null` only stops its warning, which development builds print:\n';
    out += ' * production builds leave the list out.\n';
    out += ' */\n';
    out += `const unkeyed = process.env.NODE_ENV !== 'production' ? [\n${unkeyed.join('\n')}\n] : [];\n\n`;
  }
  out += '/** Graphcache options that follow from the schema: spread them into `cacheExchange()`, before your own. */\n';
  out += 'export const graphcache = {\n';
  out += '  /** Each interface and union with its object types: fragments match by the schema, not by guessing. */\n';
  out += `  possibleTypes: {${possible.length ? `\n${possible.join('\n')}\n  ` : ''}} as Record<string, string[]>,\n`;
  if (keys.length || keyless.length || unkeyed.length || keyed) {
    const configured = Object.keys(options.keys ?? {}).length ? "the config's keyFields and keys" : "the config's keyFields";
    out += `  /** What tactiql identifies objects by (${configured}): \`() => null\` for a type with none of them. */\n`;
    const lists = [...(keyless.length ? ['keyless'] : []), ...(unkeyed.length ? ['unkeyed'] : [])];
    const all = lists.length > 1 ? `[${lists.map((list) => `...${list}`).join(', ')}]` : lists[0];
    const entries = [...(all ? [`    ...Object.fromEntries(${all}.map((name) => [name, () => null])),`] : []), ...keys];
    out += `  keys: {${entries.length ? `\n${entries.join('\n')}\n  ` : ''}},\n`;
  }
  if (options.schema) {
    // A string the type checker does not look into, and a call a bundler may drop when unused.
    const json = JSON.stringify(minifyIntrospectionQuery(introspectionFromSchema(model.schema)));
    out += "  /** The whole schema (`graphcache: 'schema'`): Graphcache also answers queries it has only part of (partial results). */\n";
    out += `  schema: /*#__PURE__*/ JSON.parse(${quote(json)}),\n`;
  }
  out += '};\n';
  return out;
}

/**
 * Whether an object type without key fields, not named in the config's `keys`, is one the
 * keyless note names: not a root, nor what a mutation or subscription returns, nor a type
 * Graphcache embeds without a word (`PageInfo`, a name that ends in `Connection` or `Edge`).
 */
function keylessCounts(model: SchemaModel, keysOf: (type: string) => readonly string[], configured: Readonly<Record<string, unknown>>): (name: string) => boolean {
  const roots = [model.queryType, model.mutationType, model.subscriptionType];
  const results = new Set<string>();
  for (const root of [model.mutationType, model.subscriptionType]) {
    const type = root ? model.schema.getType(root) : undefined;
    if (isObjectType(type)) for (const field of Object.values(type.getFields())) results.add(getNamedType(field.type).name);
  }
  const quiet = (name: string) => roots.includes(name) || results.has(name) || name === 'PageInfo' || name.endsWith('Connection') || name.endsWith('Edge');
  return (name) => !quiet(name) && !Object.hasOwn(configured, name) && !keysOf(name).length;
}

/**
 * The object types the documents select that have no key fields and that the config's `keys`
 * does not name, sorted: Graphcache keeps each inside the object that holds it. Each type an
 * interface or union can be counts (an `Actor` may be a `Mannequin`); see `keylessCounts` for
 * the ones that do not. The caller passes the documents of queries: a type only a mutation's
 * result or a subscription's event selects (an error result of a union a mutation returns) is
 * written under it and never read again by a key.
 */
export function keylessSelected(model: SchemaModel, documents: readonly string[], keysOf: (type: string) => readonly string[], configured: Readonly<Record<string, unknown>>): string[] {
  const counts = keylessCounts(model, keysOf, configured);
  const found = new Set<string>();
  for (const document of documents) {
    const info = new TypeInfo(model.schema);
    visit(parse(document), visitWithTypeInfo(info, {
      SelectionSet() {
        const type = info.getType() && getNamedType(info.getType()!);
        if (!type) return;
        for (const each of model.possibleTypes(type.name)) {
          if (counts(each)) found.add(each);
        }
      },
    }));
  }
  return [...found].sort();
}

/**
 * The schema's object types the keyless note could name (see `keylessCounts`), sorted, by the
 * config's `keyFields` and `keys`: what `tactiql init` names before any operation selects one.
 */
export function keylessInSchema(model: SchemaModel, config: { readonly keyFields: readonly string[]; readonly keys: Readonly<Record<string, readonly string[] | null>> }): string[] {
  const counts = keylessCounts(model, (type) => keyFieldsOf(model, config.keyFields, type, config.keys), config.keys);
  return Object.values(model.schema.getTypeMap()).filter((type) => isObjectType(type) && !type.name.startsWith('__') && counts(type.name)).map((type) => type.name).sort();
}

/**
 * The fields of type `ID` (not lists) of an object type without key fields: likely its key, which
 * the config does not name (`SearchResult.productVariantId`). `embedKeyless` leaves such a type noted.
 */
export function idFieldsOf(model: SchemaModel, type: string): string[] {
  const named = model.schema.getType(type);
  if (!isObjectType(named)) return [];
  return Object.values(named.getFields())
    .filter((field) => !field.args.length && !isListType(getNullableType(field.type)) && getNamedType(field.type).name === 'ID')
    .map((field) => field.name);
}

/**
 * The note `tactiql check` prints once for the types `keylessSelected` found, in a project that
 * uses Graphcache, with the two ways out: key fields for a type that has them, or `embedKeyless:
 * true` for those embedded on purpose. `ids`: each type's `ID` fields (`idFieldsOf`), which the
 * option leaves noted. With `embed` (the option set), only those are named.
 */
export function keylessNote(names: readonly string[], ids: (type: string) => readonly string[] = () => [], embed = false): string | undefined {
  const withIds = names.filter((name) => ids(name).length);
  if (!(embed ? withIds : names).length) return undefined;
  const one = withIds.length === 1;
  // Each type with ID fields, by name: the option does not cover it.
  const idText = withIds.map((name) => `${name} (${ids(name).join(', ')})`).join(', ');
  const first = withIds[0];
  const idWay = first === undefined ? '' :
    `${one ? 'a field of type ID is likely its key' : 'a field of type ID is likely the key of each'}; give ${one ? 'it' : 'each'} the one that tells ` +
    `its objects apart from every other one of its type anywhere in the data, keys: { ${first}: ['${ids(first)[0]}'] }, or say ${one ? 'it has' : 'each has'} ` +
    `none, keys: { ${first}: null }.`;
  if (embed) {
    return `${idText} ${one ? 'has' : 'have'} no key (no id, and no keys in the config), and embedKeyless leaves ${one ? 'it' : 'them'} to you: ${idWay}`;
  }
  const shown = names.length > 6 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');
  const plain = names.find((name) => !ids(name).length);
  return `${shown} ${names.length > 1 ? 'have' : 'has'} no key (no id, and no keys in the config): Graphcache keeps each inside the object that ` +
    'holds it, and startQuery(object) cannot read one again. Two ways to end this note: where a field tells the objects of a type apart from ' +
    'every other one of its type anywhere in the data (not only from those beside it in the object that holds it), give the type that key, ' +
    `keys: { ${plain ?? names[0]}: ['<field>'] }; where they are embedded on purpose, set embedKeyless: true in the config, which ends it ` +
    `for every type without a field of type ID.${idWay ? ` Not ${idText}: ${idWay}` : ''}`;
}

/**
 * The notes `tactiql check` prints for the config's `keys` entries whose every key field is an enum
 * or a Boolean: such a key tells apart only as many objects as its fields have values together,
 * in the whole cache. Right for a type with one object per value; wrong for one each object that
 * holds it has its own of (GitHub's ReactionGroup by `content`), which is `null`.
 */
export function finiteKeysNotes(model: SchemaModel, keys: Readonly<Record<string, readonly string[] | null>>): string[] {
  const notes: string[] = [];
  for (const [type, fields] of Object.entries(keys).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!fields?.length) continue;
    const kinds: { field: string; what: string; values: number }[] = [];
    for (const name of fields) {
      const field = model.field(type, name);
      const named = field && getNamedType(field.type);
      if (named && isEnumType(named)) kinds.push({ field: name, what: `an enum of ${named.getValues().length} values`, values: named.getValues().length });
      else if (named?.name === 'Boolean') kinds.push({ field: name, what: 'a Boolean', values: 2 });
      else break;
    }
    if (kinds.length !== fields.length) continue;
    const most = kinds.reduce((product, kind) => product * kind.values, 1);
    const names = kinds.map((kind) => kind.field);
    const keyedBy = names.length === 1 ? `${names[0]} alone, ${kinds[0]!.what}` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}, ${kinds.map((kind) => kind.what).join(' and ')}`;
    notes.push(`${type} is keyed by ${keyedBy}: the cache can hold at most ${most} ${type} object${most === 1 ? '' : 's'}. ` +
      `If there is one per ${holdersOf(model, type)}, set keys: { ${type}: null }.`);
  }
  return notes;
}

/** What holds objects of a type, for the note above: the interfaces that declare a field of it, else the object types with one. */
function holdersOf(model: SchemaModel, type: string): string {
  const interfaces: string[] = [];
  const objects: string[] = [];
  for (const named of Object.values(model.schema.getTypeMap())) {
    if (named.name.startsWith('__') || (!isObjectType(named) && !isInterfaceType(named))) continue;
    // The root types hold no object of their own: a field there reads one, it does not own one.
    if ([model.schema.getQueryType(), model.schema.getMutationType(), model.schema.getSubscriptionType()].includes(named as GraphQLObjectType)) continue;
    if (!Object.values(named.getFields()).some((field) => getNamedType(field.type).name === type)) continue;
    (isInterfaceType(named) ? interfaces : objects).push(named.name);
  }
  const covered = new Set(interfaces.flatMap((name) => model.possibleTypes(name)));
  const shown = interfaces.length ? interfaces.sort() : objects.filter((name) => !covered.has(name) && !name.endsWith('Payload')).sort();
  if (!shown.length) return 'object that holds it';
  return shown.length > 3 ? `${shown.slice(0, 3).join(', ')} or other object that holds it` : shown.join(' or ');
}

/** A single-quoted JavaScript string of a JSON text. */
function quote(text: string): string {
  return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** The nearest package.json at or above a directory. */
function packageJsonOf(dir: string): string | undefined {
  for (let current = dir; ; current = dirname(current)) {
    const candidate = join(current, 'package.json');
    if (existsSync(candidate)) return candidate;
    if (dirname(current) === current) return undefined;
  }
}

/** The version of Graphcache installed for the project, and where its manifest is. */
export function installedGraphcache(root: string): { version: string; file: string } | undefined {
  try {
    const file = createRequire(join(root, 'noop.js')).resolve(`${GRAPHCACHE_PACKAGE}/package.json`);
    return { version: JSON.parse(readFileSync(file, 'utf8')).version, file };
  } catch {
    return undefined;
  }
}

function olderThan(version: string, than: readonly number[]): boolean {
  const parts = version.split(/[.+-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < than.length; index++) {
    if ((parts[index] ?? 0) !== than[index]) return (parts[index] ?? 0) < than[index]!;
  }
  return false;
}

/**
 * TACTIQL1250: the installed Graphcache predates `possibleTypes` (8.1.0), so it ignores the
 * generated map and keeps matching fragments by guessing. At the dependency in the
 * project's package.json, else at the installed package's manifest.
 */
export function graphcacheVersionDiagnostic(root: string): Diagnostic | undefined {
  const installed = installedGraphcache(root);
  if (!installed || !olderThan(installed.version, POSSIBLE_TYPES_SINCE)) return undefined;
  const manifest = packageJsonOf(root);
  const text = manifest ? readFileSync(manifest, 'utf8') : '';
  const at = text.indexOf(`"${GRAPHCACHE_PACKAGE}"`);
  const file = at >= 0 && manifest ? manifest : installed.file;
  const start = at >= 0 ? at : 0;
  const before = (at >= 0 ? text : '').slice(0, start);
  return {
    severity: 'warning',
    code: codes.graphcacheVersion,
    recipe: 'update-graphcache',
    message: `${GRAPHCACHE_PACKAGE} ${installed.version} is installed, which ignores the generated possibleTypes (they are read since 8.1.0): ` +
      'Graphcache keeps matching fragments on interfaces and unions by guessing, and warns "Heuristic Fragment Matching". ' +
      `Update it: ${GRAPHCACHE_PACKAGE}@^9.`,
    file,
    start,
    end: at >= 0 ? start + GRAPHCACHE_PACKAGE.length + 2 : 0,
    line: before.split('\n').length,
    column: start - (before.lastIndexOf('\n') + 1) + 1,
  };
}

/** What `mockClient()` needs of a schema (`SchemaTable` of `@tactiql/runtime/testing`). */
export interface SchemaTableData {
  roots: { query?: string; mutation?: string; subscription?: string };
  types: Record<string, Record<string, string>>;
  possibleTypes: Record<string, string[]>;
  /** Each field's arguments a default reaches (`defaultsOf`), by type and field: their input types and defaults. */
  arguments: Record<string, Record<string, Record<string, InputSpec>>>;
  /** Each input object type's fields a default reaches, likewise. */
  inputs: Record<string, Record<string, InputSpec>>;
}

/** An argument or input field: its GraphQL type (`'[String!]'`) and its default, when the schema gives one. */
export interface InputSpec { type: string; default?: unknown }

/**
 * The arguments and input fields a default reaches: one with a default, or of an input type
 * with such a field (however deep). The others reach a fixture's function as the document
 * gives them, so they are left out.
 */
function defaultsOf(types: readonly GraphQLNamedType[]): Pick<SchemaTableData, 'arguments' | 'inputs'> {
  const inputs = types.filter(isInputObjectType);
  const reaching = new Set<string>();
  const reaches = (input: GraphQLArgument | GraphQLInputField) => hasDefault(input) || reaching.has(getNamedType(input.type).name);
  for (let grew = true; grew;) {
    grew = false;
    for (const type of inputs) {
      if (reaching.has(type.name) || !Object.values(type.getFields()).some(reaches)) continue;
      reaching.add(type.name);
      grew = true;
    }
  }
  const specs = (fields: readonly (GraphQLArgument | GraphQLInputField)[]) => Object.fromEntries(fields.filter(reaches).map((field) => [field.name, inputSpec(field)]));
  return {
    arguments: Object.fromEntries(types.filter(isObjectType).flatMap((type) => {
      const fields = Object.values(type.getFields()).filter((field) => field.args.some(reaches)).map((field) => [field.name, specs(field.args)]);
      return fields.length ? [[type.name, Object.fromEntries(fields)]] : [];
    })),
    inputs: Object.fromEntries(inputs.filter((type) => reaching.has(type.name)).map((type) => [type.name, specs(Object.values(type.getFields()))])),
  };
}

/** An argument's or input field's type and default value, as a server coerces it (enums by name, input objects with their own defaults). */
function inputSpec(input: GraphQLArgument | GraphQLInputField): InputSpec {
  const spec: InputSpec = { type: String(input.type) };
  const given = input.default;
  const value = given?.value !== undefined ? given.value : given?.literal ? coerceInputLiteral(given.literal, input.type) : undefined;
  if (value !== undefined) spec.default = value;
  return spec;
}

/**
 * Each object type's fields with their GraphQL types (to write `__typename`, to null what a
 * non-null field's error nulls, to tell objects from custom scalars) and the possible types
 * of each interface and union (to match fragments), sorted by name; the arguments and input
 * fields a default reaches, with their types and defaults (to call a fixture's function with
 * the arguments a server would).
 */
export function schemaTable(model: SchemaModel): SchemaTableData {
  const types = Object.values(model.schema.getTypeMap())
    .filter((type) => !type.name.startsWith('__'))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const roots: SchemaTableData['roots'] = {};
  if (model.queryType) roots.query = model.queryType;
  if (model.mutationType) roots.mutation = model.mutationType;
  if (model.subscriptionType) roots.subscription = model.subscriptionType;
  return {
    roots,
    types: Object.fromEntries(types.filter(isObjectType).map((type) =>
      [type.name, Object.fromEntries(Object.values(type.getFields()).map((field) => [field.name, String(field.type)]))])),
    possibleTypes: Object.fromEntries(types.filter(isAbstractType).map((type) => [type.name, [...model.possibleTypes(type.name)]])),
    ...defaultsOf(types),
  };
}

/**
 * `graphql.testing.ts`: `mockClient` of `@tactiql/runtime/testing` bound to the schema's
 * table (`schemaTable`). Only tests import it.
 */
export function generateTestingModule(model: SchemaModel, generated: string, directives = false): string {
  const table = schemaTable(model);
  const record = (entries: [string, string][]) => entries.map(([name, value]) => `    ${name}: ${value},`).join('\n');
  const objects = record(Object.entries(table.types).map(([name, fields]) =>
    [name, `{ ${Object.entries(fields).map(([field, type]) => `${field}: '${type}'`).join(', ')} }`]));
  const possible = record(Object.entries(table.possibleTypes).map(([name, members]) => [name, `[${members.map((member) => `'${member}'`).join(', ')}]`]));
  const spec = ({ type, ...rest }: InputSpec) => `{ type: '${type}'${'default' in rest ? `, default: ${JSON.stringify(rest.default)}` : ''} }`;
  const specs = (entries: Record<string, InputSpec>) => `{ ${Object.entries(entries).map(([name, value]) => `${name}: ${spec(value)}`).join(', ')} }`;
  const argumentsOf = record(Object.entries(table.arguments).map(([name, fields]) =>
    [name, `{ ${Object.entries(fields).map(([field, args]) => `${field}: ${specs(args)}`).join(', ')} }`]));
  const inputs = record(Object.entries(table.inputs).map(([name, fields]) => [name, specs(fields)]));
  const roots = Object.entries(table.roots).map(([kind, name]) => `${kind}: '${name}'`);
  const root = (name: string | undefined) => name ?? 'never';
  // The config's operation directives: `mockClient(fixture, { directives })` takes the values `connect` does.
  const imports = [...new Set(Object.values(table.roots)), ...(directives ? ['$Directives'] : [])];
  let out = '// Generated by tactiql from the schema. Do not edit: `tactiql codegen` writes it again. Only tests import it.\n';
  out += "import { bindMockClient, type ExactFixture, type MockFixture, type SchemaTable } from '@tactiql/runtime/testing';\n";
  if (imports.length) out += `import type { ${imports.join(', ')} } from './${generated}';\n`;
  out += "\n/** What the mock client knows of the schema: each object type's fields and types, the possible types, and the arguments and input fields with their defaults. */\n";
  out += 'const table: SchemaTable = {\n';
  out += `  roots: { ${roots.join(', ')} },\n`;
  out += `  types: {${objects ? `\n${objects}\n  ` : ''}},\n`;
  out += `  possibleTypes: {${possible ? `\n${possible}\n  ` : ''}},\n`;
  out += `  arguments: {${argumentsOf ? `\n${argumentsOf}\n  ` : ''}},\n`;
  out += `  inputs: {${inputs ? `\n${inputs}\n  ` : ''}},\n`;
  out += '};\n\n';
  out += "/** The fixture of `mockClient()`: the schema's roots, with field names; a field is a value or a function of its arguments. */\n";
  out += `export type ClientFixture = MockFixture<${root(model.queryType)}, ${root(model.mutationType)}, ${root(model.subscriptionType)}>;\n\n`;
  out += '/**\n';
  out += " * A urql client whose answers are read from a fixture by each operation's document, as a server would:\n";
  out += " * `render(<Provider value={mockClient({ query: { viewer: { name: 'Ada' } } })}><Screen /></Provider>)`.\n";
  out += ' * A field the operation does not select is not in the data, whatever the fixture has. A field function that\n';
  out += ' * throws is an error at its path, one that returns a promise a request in flight; `mockClient.networkError()`\n';
  out += ' * fails the request. `{ exchanges: [cacheExchange({ ...graphcache })] }` puts Graphcache in front.\n';
  out += ' * `tactiql print --fixture <Screen>` prints the call for a screen and the queries below it.\n';
  out += ' */\n';
  out += `export const mockClient = bindMockClient<ClientFixture${directives ? ', $Directives' : ''}>(table);\n\n`;
  out += '/**\n';
  out += " * A fixture kept in a variable, as written: `status: 'OPEN'` stays `'OPEN'` (a plain const widens it to `string`),\n";
  out += " * and a value or field the schema does not have is one error at it (`\"Todo has no field staus\"`). As\n";
  out += ' * `{ ... } satisfies ClientFixture`, which a test can write instead.\n';
  out += ' */\n';
  out += 'export function defineFixture<F extends ClientFixture>(fixture: F & ExactFixture<ClientFixture, F>): F {\n';
  out += '  return fixture;\n';
  out += '}\n';
  return out;
}
