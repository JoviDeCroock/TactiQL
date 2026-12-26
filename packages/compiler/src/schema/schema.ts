/**
 * The schema as the compiler asks it, and how it is read: SDL files, introspection results, an
 * endpoint.
 */
import { readSourceText } from '../shared/source-text.ts';
import { isAbsolute, relative } from 'node:path';
import { codes } from '../diagnostics/diagnostics.ts';
import { nearestNote, nearestPhrase, nearestTypeNames } from '../shared/nearest-names.ts';
import { codegenWork } from './generated-record.ts';
import { isRequiredInput } from './schema-defaults.ts';
import {
  buildASTSchema,
  buildClientSchema,
  GraphQLSchema,
  Kind,
  parse,
  specifiedScalarTypes,
  validateSchema,
  type DocumentNode,
  type GraphQLError,
  type TypeNode,
  getIntrospectionQuery,
  printSchema,
  type IntrospectionQuery,
  getNamedType,
  getNullableType,
  isAbstractType,
  isCompositeType,
  isEnumType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isSpecifiedScalarType,
  type GraphQLField,
  type GraphQLNamedType,
  isUnionType,
} from 'graphql';

/** `@defer` as graphql-js 17 declares it: what `later: 'defer'` adds to an SDL without it. */
export const DEFER_DIRECTIVE = 'directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT';

/** Schema lookups the analyzer needs, memoized by type name. */
export class SchemaModel {
  readonly schema: GraphQLSchema;
  readonly queryType: string | undefined;
  readonly mutationType: string | undefined;
  readonly subscriptionType: string | undefined;
  private possible = new Map<string, readonly string[]>();
  private callable: boolean | undefined;
  private names: Set<string> | undefined;

  constructor(schema: GraphQLSchema) {
    this.schema = schema;
    this.queryType = schema.getQueryType()?.name;
    this.mutationType = schema.getMutationType()?.name;
    this.subscriptionType = schema.getSubscriptionType()?.name;
  }

  /**
   * The schema as the server has it: documents are validated against it as it is (`assumeValid`),
   * so a rule of schema validity that does not concern a document (an implementation's field
   * deprecated where the interface's is not, as in GitHub's schema) never stops a compile;
   * `problems` lists what graphql-js says of it. A schema codegen cannot type (a field of a type
   * it does not define, a field returning a union of nothing) throws a `SchemaError` naming the
   * type and field. `files`: where each file's text starts in `sdl`, for those places.
   */
  static fromSDL(sdl: string, files?: readonly SchemaFile[]): SchemaModel {
    codegenWork.schemaBuilds++;
    let document: DocumentNode;
    try {
      document = parse(sdl);
    } catch (error) {
      // A file that is not SDL: where, and what the parser expected there.
      const offset = (error as GraphQLError).positions?.[0];
      throw new Error(`tactiql: ${place(offset, sdl, files) || 'the schema'} is not GraphQL SDL: ${(error as GraphQLError).message} A schema file is SDL (.graphql), or an introspection result (.json).`);
    }
    let schema: GraphQLSchema;
    try {
      // `assumeValid` skips the rules of SDL too (a directive nobody declared, say): `problems` runs them.
      schema = buildASTSchema(document, { assumeValid: true });
    } catch (error) {
      throw untypeable(document, sdl, files) ?? error;
    }
    const empty = emptyUnions(schema, sdl, files);
    if (empty) throw empty;
    const model = new SchemaModel(schema);
    model.document = document;
    model.sdl = sdl;
    model.files = files;
    return model;
  }

  /** The schema's text, when it was built from SDL: what the generated module is made from (see `generatedInputs`). */
  sdl: string | undefined;

  /** Where each file's text starts in `sdl`, when it was read from files (`fromFiles`): for `definitionOf`. */
  files: readonly SchemaFile[] | undefined;

  /**
   * Where the schema defines a field, `extend type` included: the file and the range of the field's name in it, or for a
   * file read from an introspection result (its SDL printed here, no line of the file) that file alone.
   */
  definitionOf(type: string, field: string): { file: string; start: number; end: number; line: number; column: number } | { file: string; introspection: true } | undefined {
    const loc = this.field(type, field)?.astNode?.name.loc;
    if (!loc || !this.files) return undefined;
    const at = this.files.find((each) => loc.start >= each.start && loc.start < each.start + each.text.length);
    if (!at) return undefined;
    if (at.introspection) return { file: at.file, introspection: true };
    const start = loc.start - at.start;
    const before = at.text.slice(0, start);
    const line = before.split('\n').length;
    return { file: at.file, start, end: loc.end - at.start, line, column: start - before.lastIndexOf('\n') };
  }

  /** The parsed SDL (its nodes are the schema's `astNode`s already): `problems` builds from it without parsing again. */
  private document: DocumentNode | undefined;
  private validity: readonly string[] | undefined;

  /**
   * What graphql-js says is wrong with the schema, which TactiQL compiles against as it is: for the note
   * of `tactiql check`, never per operation. Computed when asked (a schema of GitHub's size takes a while).
   */
  get problems(): readonly string[] {
    if (this.validity) return this.validity;
    // Built again from the parsed SDL without `assumeValid`: the rules of SDL run, and the schema is one graphql-js validates.
    let sdl: readonly string[] = [];
    let schema: GraphQLSchema | undefined;
    try {
      if (this.document) schema = buildASTSchema(this.document);
    } catch (error) {
      sdl = (error as Error).message.split('\n\n');
    }
    schema ??= new GraphQLSchema({ ...this.schema.toConfig(), assumeValid: false });
    this.validity = [...sdl, ...validateSchema(schema).map((error) => error.message)];
    return this.validity;
  }

  /**
   * `later: 'defer'` (the config's): the server answers `@defer` although its SDL does not
   * declare it, so the directive is declared here (documents are validated with it). Messages name the files relative to
   * `root` (the config's).
   */
  static fromFiles(files: readonly string[], later?: 'defer', root: string = process.cwd()): SchemaModel {
    const read = files.map((file) => schemaText(file, root));
    const texts = read.map((entry) => entry.text);
    const sdl = texts.join('\n\n');
    let start = 0;
    const places = files.map((file, index) => {
      const place = { file, shown: isAbsolute(file) ? displayed(file, root) : file, start, text: texts[index]!, introspection: read[index]!.introspection };
      start += texts[index]!.length + 2;
      return place;
    });
    return SchemaModel.fromSDL(later === 'defer' && !/\bdirective\s+@defer\b/.test(sdl) ? `${sdl}\n\n${DEFER_DIRECTIVE}\n` : sdl, places);
  }

  /** Whether documents can ask for a response in parts: the schema has `@defer` (the SDL's, or the config's `later: 'defer'`). */
  get canDefer(): boolean {
    return !!this.schema.getDirective('defer');
  }

  type(name: string): GraphQLNamedType | undefined {
    return this.schema.getType(name) ?? undefined;
  }

  isComposite(name: string): boolean {
    const type = this.type(name);
    return !!type && isCompositeType(type);
  }

  /**
   * Of these field names, those a message may give as an example of the names a key should be typed as: fields of every one
   * of the types that are a scalar or an enum, take no arguments and are not deprecated. A key typed so costs what reading
   * each by name does; an object, a list, a field with arguments or a deprecated one would be reported again.
   */
  keyExamples(typenames: readonly string[], names: readonly string[]): string[] {
    return names.filter((name) => name !== '__typename' && typenames.length > 0 && typenames.every((typename) => {
      const field = this.field(typename, name);
      if (!field || field.args.length || field.deprecationReason != null) return false;
      const type = getNullableType(field.type);
      return !isListType(type) && !this.isComposite(getNamedType(type).name);
    }));
  }

  isAbstract(name: string): boolean {
    const type = this.type(name);
    return !!type && isAbstractType(type);
  }

  /** Concrete object types a composite type can resolve to, sorted by name. */
  possibleTypes(name: string): readonly string[] {
    let result = this.possible.get(name);
    if (!result) {
      const type = this.type(name);
      if (type && isObjectType(type)) result = [type.name];
      else if (type && isAbstractType(type)) {
        result = this.schema.getPossibleTypes(type).map((t) => t.name).sort();
      } else result = [];
      this.possible.set(name, result);
    }
    return result;
  }

  /** Field definition on an object or interface type. Unions have no fields. */
  field(typeName: string, fieldName: string): GraphQLField<unknown, unknown> | undefined {
    const type = this.type(typeName);
    if (type && (isObjectType(type) || isInterfaceType(type))) return type.getFields()[fieldName];
    return undefined;
  }

  /**
   * ` (the nearest is "text")` for a message that says `name` is no field of `types`: their fields it is most likely a
   * misspelling of (see `nearestNames`), those without arguments only where `keyed`; empty when none is near.
   */
  nearestField(types: readonly string[], name: string, keyed = false): string {
    const names = types.flatMap((typeName) => {
      const type = this.type(typeName);
      return type && (isObjectType(type) || isInterfaceType(type)) ? Object.values(type.getFields()).filter((field) => !keyed || !field.args.length).map((field) => field.name) : [];
    });
    return nearestNote(name, names);
  }

  /** ` (the nearest is "Repository")` for a message that says `name` is no type: the object, interface or union types it most likely meant (`nearestTypeNames`); empty when none is near. */
  nearestType(name: string): string {
    const types = Object.values(this.schema.getTypeMap()).filter((type) => !type.name.startsWith('__') && isCompositeType(type)).map((type) => type.name);
    return nearestPhrase(nearestTypeNames(name, types));
  }

  /** Whether a type has a field that is read with and without its arguments (see `readableWithout`), so typed a value and a function. */
  hasCallableField(): boolean {
    return (this.callable ??= Object.values(this.schema.getTypeMap()).some((type) => (isObjectType(type) || isInterfaceType(type)) &&
      Object.values(type.getFields()).some((field) => field.args.length > 0 && isNonNullType(field.type) && !field.args.some(isRequiredInput))));
  }

  /** Whether any object or interface type has a field of this name; a cheap filter. */
  isFieldName(name: string): boolean {
    if (!this.names) {
      this.names = new Set(['__typename']);
      for (const type of Object.values(this.schema.getTypeMap())) {
        if (isObjectType(type) || isInterfaceType(type)) for (const field of Object.keys(type.getFields())) this.names.add(field);
      }
    }
    return this.names.has(name);
  }

  /** Name of the composite type a field returns, if it returns one. */
  compositeFieldType(field: GraphQLField<unknown, unknown>): string | undefined {
    const named = getNamedType(field.type);
    return isCompositeType(named) ? named.name : undefined;
  }

  /**
   * Whether a field's generated TypeScript type is a primitive: a built-in scalar or an
   * enum. Custom scalars are typed as configured, which may be anything.
   */
  isPrimitiveField(field: GraphQLField<unknown, unknown>): boolean {
    const named = getNamedType(field.type);
    return isEnumType(named) || isSpecifiedScalarType(named);
  }

  /**
   * Find the type condition that describes a set of concrete object types: the type
   * itself for a single object type, otherwise the tightest abstract type covering them.
   */
  typeConditionFor(typenames: readonly string[], hint?: string): string | undefined {
    if (typenames.length === 1) return typenames[0];
    if (!typenames.length) return undefined;
    const covers = (name: string) => {
      const possible = this.possibleTypes(name);
      return typenames.every((t) => possible.includes(t));
    };
    if (hint && this.isAbstract(hint) && covers(hint)) return hint;
    let best: string | undefined;
    let bestSize = Infinity;
    for (const type of Object.values(this.schema.getTypeMap())) {
      if (!isAbstractType(type) || !covers(type.name)) continue;
      const size = this.possibleTypes(type.name).length;
      if (size < bestSize || (size === bestSize && best !== undefined && type.name < best)) {
        best = type.name;
        bestSize = size;
      }
    }
    return best;
  }

  /** The union or interface of the fewest types that can be one of each of these groups of object types, if there is any. */
  mixing(groups: readonly (readonly string[])[]): string | undefined {
    const size = (name: string) => this.possibleTypes(name).length;
    return Object.keys(this.schema.getTypeMap())
      .filter((name) => this.isAbstract(name) && groups.every((group) => this.possibleTypes(name).some((type) => group.includes(type))))
      .sort((a, b) => size(a) - size(b) || (a < b ? -1 : 1))[0];
  }
}

/**
 * The inline fragments that select the key fields of each object type an interface or union
 * can be (see `withKeyFragments` in print.ts), sorted by type: none for an object type, and
 * none for a type whose own key fields cover every type it can be (`Node { id }`). Types with
 * the same key fields share a fragment on an interface that declares them, when each type of
 * the selection that has that interface has those key fields or none (`... on Node { id }` for
 * the `Actor`s that are a `Bot`, an `Organization`, ...): one fragment where a union of forty
 * types would print forty. The others get one each (`... on Repository { nameWithOwner }`).
 */
export function keyFragmentsOf(model: SchemaModel, keysOf: (type: string) => readonly string[], type: string): { on: string; keys: readonly string[]; types: readonly string[] }[] {
  if (!model.isAbstract(type)) return [];
  const inherited = keysOf(type);
  const possible = model.possibleTypes(type);
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((key, i) => key === b[i]);
  // The types whose keys the set does not select itself, by their key fields.
  const groups = new Map<string, { keys: readonly string[]; types: string[] }>();
  for (const each of possible) {
    const keys = keysOf(each);
    if (!keys.length || keys.every((key) => inherited.includes(key))) continue;
    const id = JSON.stringify(keys);
    const group = groups.get(id) ?? { keys, types: [] };
    group.types.push(each);
    groups.set(id, group);
  }
  const out: { on: string; keys: readonly string[]; types: readonly string[] }[] = [];
  const interfaces = Object.values(model.schema.getTypeMap()).filter((one) => isInterfaceType(one) && one.name !== type && !one.name.startsWith('__'));
  for (const { keys, types } of groups.values()) {
    const left = new Set(types);
    for (;;) {
      let best: { on: string; types: string[] } | undefined;
      for (const candidate of interfaces) {
        if (!keys.every((key) => model.field(candidate.name, key)?.args.length === 0)) continue;
        const shared = model.possibleTypes(candidate.name).filter((one) => possible.includes(one));
        // A type without keys (`keys: { Bot: null }`) may share it: there the fragment's fields are extra
        // fields, never its key (entities, `places` and Graphcache's `keys` take a type's keys from `keysOf`;
        // packages/runtime/test/keyless-member.test.ts shows both caches keep such a Bot embedded).
        if (!shared.every((one) => same(keysOf(one), keys) || !keysOf(one).length)) continue;
        const covered = shared.filter((one) => left.has(one));
        if (covered.length > (best?.types.length ?? 1) || (best && covered.length === best.types.length && candidate.name < best.on)) best = { on: candidate.name, types: covered };
      }
      if (!best) break;
      out.push({ on: best.on, keys, types: best.types });
      for (const one of best.types) left.delete(one);
    }
    for (const one of left) out.push({ on: one, keys, types: [one] });
  }
  return out.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
}

/**
 * Why a `Query` field cannot read an object of `type` again by its key (`refetch` in the
 * config, and `node(id:)`): undefined when it can. It must return the type (or one it
 * may be), and each of its arguments must be a field of the type without arguments, of
 * the same type, which the field's value is then read from.
 */
export function refetchProblem(model: SchemaModel, type: string, name: string): string | undefined {
  const query = model.queryType;
  if (!model.type(type)) return `there is no type ${type} in the schema${model.nearestType(type)}.`;
  const field = query ? model.field(query, name) : undefined;
  const returns = (field: GraphQLField<unknown, unknown>) => {
    const returned = getNamedType(field.type).name;
    return returned === type || model.possibleTypes(returned).includes(type) || model.possibleTypes(type).every((one) => model.possibleTypes(returned).includes(one));
  };
  if (!field) {
    // The nearest among the Query fields that return one of the type.
    const fitting = Object.values(model.schema.getQueryType()?.getFields() ?? {}).filter((each) => returns(each) && !isListType(getNullableType(each.type))).map((each) => each.name);
    return `${query ?? 'the schema'} has no field "${name}"${nearestNote(name, fitting)}.`;
  }
  if (!returns(field)) {
    return `${query}.${name} returns ${String(field.type)}, not ${type}.`;
  }
  if (isListType(getNullableType(field.type))) return `${query}.${name} returns a list, ${String(field.type)}, not one ${type}.`;
  if (!field.args.length) return `${query}.${name} takes no arguments, so it cannot read the ${type} a list belongs to by its key.`;
  for (const arg of field.args) {
    const own = model.field(type, arg.name);
    if (!own || own.args.length) return `${query}.${name} takes "${arg.name}", and ${type} has no field "${arg.name}" to take it from.`;
    if (getNamedType(own.type).name !== getNamedType(arg.type).name) {
      return `${query}.${name} takes "${arg.name}" as ${String(arg.type)}, and ${type}.${arg.name} is ${String(own.type)}.`;
    }
  }
  return undefined;
}

/**
 * The SDL of a GraphQL endpoint, by introspection (`tactiql init --schema <url>`). The headers
 * are sent with the request and kept nowhere else.
 */
export async function introspectSchema(url: string, headers: Readonly<Record<string, string>> = {}): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/graphql-response+json, application/json', ...headers },
      body: JSON.stringify({ query: getIntrospectionQuery({ descriptions: true, inputValueDeprecation: true }), operationName: 'IntrospectionQuery' }),
    });
  } catch (error) {
    throw new Error(`tactiql: could not reach ${url} to introspect its schema: ${(error as Error).cause instanceof Error ? ((error as Error).cause as Error).message : (error as Error).message}.`);
  }
  const text = await response.text();
  let body: { data?: IntrospectionQuery | null; errors?: readonly { message: string }[] } | undefined;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const auth = response.status === 401 || response.status === 403
    ? ' If the endpoint needs a header, pass it: --header "Authorization: Bearer $TOKEN" (read from your environment; tactiql writes it nowhere).'
    : '';
  if (!body?.data) {
    const why = body?.errors?.length ? body.errors.map((error) => error.message).join('; ') : `HTTP ${response.status}${body ? '' : ', not a GraphQL response'}`;
    throw new Error(`tactiql: introspecting ${url} failed: ${why}.${auth}`);
  }
  return `${printSchema(buildClientSchema(body.data))}\n`;
}

/** A schema file, and where its text starts in the SDL of all of them. */
export interface SchemaFile {
  readonly file: string;
  /** The file as messages name it (relative to the project's root); `file` when not given. */
  readonly shown?: string;
  readonly start: number;
  readonly text: string;
  /** Read from an introspection result: `text` is its SDL, printed here, so a line in it is no line of the file. */
  readonly introspection?: boolean;
}

/**
 * A schema file's SDL: the file's text, or, for an introspection result (a `.json` file, or text
 * that starts with `{`: `{ "__schema": … }` or the response `{ "data": { "__schema": … } }`), the
 * SDL of the schema it describes. What it cannot say is a `tactiql:` error naming the file.
 */
function schemaText(file: string, base: string): { text: string; introspection: boolean } {
  let text: string;
  try {
    // Without a byte order mark: JSON.parse refuses one, and positions in the file are in the text without it.
    text = readSourceText(file);
  } catch (error) {
    throw new Error(`tactiql: cannot read the schema file ${displayed(file, base)}: ${(error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (error as Error).message}. The config's "schema" names SDL files (.graphql) or introspection results (.json).`);
  }
  if (!/\.json$/i.test(file) && !text.trimStart().startsWith('{')) return { text, introspection: false };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    const { at, why } = notJson(text);
    throw new Error(`tactiql: ${displayed(file, base)}:${at} is not JSON: ${why}. A .json schema file is an introspection result: { "__schema": … } or { "data": { "__schema": … } }.`);
  }
  const body = json as { __schema?: unknown; data?: { __schema?: unknown } } | null;
  const introspection = body?.__schema ? body : body?.data?.__schema ? body.data : undefined;
  if (!introspection) {
    throw new Error(`tactiql: ${displayed(file, base)} is JSON but no introspection result: it has no "__schema"${body?.data ? ' (nor has its "data")' : ''}. Save the response to the introspection query ({ "__schema": … } or { "data": { "__schema": … } }), or the schema's SDL as a .graphql file.`);
  }
  try {
    return { text: `${printSchema(buildClientSchema(introspection as IntrospectionQuery, { assumeValid: true }))}\n`, introspection: true };
  } catch (error) {
    throw new Error(`tactiql: ${displayed(file, base)} is not an introspection result graphql-js can read: ${(error as Error).message}`);
  }
}

/** Where JSON.parse stops in `text` (`3:15`) and why (`unexpected ","`), for a message that names the file. */
export function notJson(text: string): { at: string; why: string } {
  const offset = jsonError(text);
  const char = text[offset];
  // A space JSON does not take (a no-break space in pasted text) looks like one it does: said by its code.
  const code = char !== undefined && /[^\S ]/.test(char) ? ` (U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')})` : '';
  return { at: lineColumn(text, offset), why: char === undefined ? 'it ends early' : `unexpected ${JSON.stringify(char)}${code}` };
}

/** A JSON string, number or literal, from `lastIndex`. */
const JSON_TOKEN = /(?:"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y;

/** Where JSON.parse stopped in `text` (its message has no position for every error): the offset of the first character that is not JSON. */
function jsonError(text: string): number {
  let at = 0;
  const space = () => {
    while (/[ \t\r\n]/.test(text[at] ?? '')) at++;
  };
  const fail = (): never => {
    throw at;
  };
  const value = (): void => {
    space();
    const char = text[at];
    if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']';
      at++;
      space();
      if (text[at] === close) return void at++;
      for (;;) {
        if (close === '}') {
          space();
          if (text[at] !== '"') fail();
          value();
          space();
          if (text[at] !== ':') fail();
          at++;
        }
        value();
        space();
        if (text[at] === close) return void at++;
        if (text[at] !== ',') fail();
        at++;
      }
    }
    JSON_TOKEN.lastIndex = at;
    const token = JSON_TOKEN.exec(text);
    if (!token) fail();
    at += token![0].length;
  };
  try {
    value();
    space();
    return at;
  } catch (offset) {
    return offset as number;
  }
}

function lineColumn(text: string, offset: number): string {
  const before = text.slice(0, offset).split('\n');
  return `${before.length}:${before.at(-1)!.length + 1}`;
}

/** A schema codegen cannot type (TACTIQL2006): thrown when the compiler starts, with the places in the schema files. */
export class SchemaError extends Error {
  readonly code = codes.untypeableSchema;
}

/** `schema.graphql:4:3` for an offset into the joined SDL; the offset alone without the files. */
function place(offset: number | undefined, sdl: string, files: readonly SchemaFile[] | undefined): string {
  if (offset === undefined) return '';
  const owner = files?.findLast((file) => file.start <= offset);
  const text = owner ? owner.text : sdl;
  const at = owner ? offset - owner.start : offset;
  const before = text.slice(0, at).split('\n');
  const file = owner ? owner.shown ?? (isAbsolute(owner.file) ? displayed(owner.file) : owner.file) : 'the schema';
  // An introspection result's SDL is printed here: its lines are none of the file's.
  if (owner?.introspection) return `${file} (introspection)`;
  return `${file}:${before.length}:${before.at(-1)!.length + 1}`;
}

/**
 * A file as a message names it: relative to `base` when it is under it. `base` is the project's root, or the directory a
 * config is looked for in (a CLI run with `--cwd`), not this process's working directory, which can be anywhere.
 */
export function displayed(file: string, base: string = process.cwd()): string {
  const near = relative(base, file);
  return near.startsWith('..') || isAbsolute(near) ? file : near;
}

function namedType(node: TypeNode): { name: string; start: number | undefined } {
  while (node.kind !== Kind.NAMED_TYPE) node = node.type;
  return { name: node.name.value, start: node.loc?.start };
}

const HELP = 'TactiQL compiles against the server\'s schema as it is, but cannot type a field whose type is not there. ' +
  'Download the schema again (an introspection of the server has every type it returns), or add the missing definition to the schema files.';

/** The references to types the SDL does not define, by type and field: why the schema could not be built. */
function untypeable(document: DocumentNode, sdl: string, files: readonly SchemaFile[] | undefined): SchemaError | undefined {
  const defined = new Set<string>(specifiedScalarTypes.map((type) => type.name));
  for (const definition of document.definitions) {
    if ('name' in definition && definition.name && definition.kind.endsWith('TypeDefinition')) defined.add(definition.name.value);
  }
  const found: string[] = [];
  const check = (node: TypeNode, what: string) => {
    const { name, start } = namedType(node);
    if (!defined.has(name)) found.push(`${place(start, sdl, files)} - ${what} has type ${name}, which the schema does not define.`);
  };
  for (const definition of document.definitions) {
    if (!('name' in definition) || !definition.name) continue;
    const owner = definition.name.value;
    if ('interfaces' in definition) {
      for (const node of definition.interfaces ?? []) {
        if (!defined.has(node.name.value)) found.push(`${place(node.loc?.start, sdl, files)} - ${owner} implements ${node.name.value}, which the schema does not define.`);
      }
    }
    if (definition.kind === Kind.UNION_TYPE_DEFINITION || definition.kind === Kind.UNION_TYPE_EXTENSION) {
      for (const node of definition.types ?? []) {
        if (!defined.has(node.name.value)) found.push(`${place(node.loc?.start, sdl, files)} - union ${owner} has the member ${node.name.value}, which the schema does not define.`);
      }
    }
    if (definition.kind === Kind.DIRECTIVE_DEFINITION) {
      for (const argument of definition.arguments ?? []) check(argument.type, `@${owner}(${argument.name.value}:)`);
    }
    if ('fields' in definition) {
      for (const field of definition.fields ?? []) {
        check(field.type, `${owner}.${field.name.value}`);
        for (const argument of 'arguments' in field ? field.arguments ?? [] : []) check(argument.type, `${owner}.${field.name.value}(${argument.name.value}:)`);
      }
    }
  }
  if (!found.length) return undefined;
  return new SchemaError(`tactiql: ${codes.untypeableSchema} the schema refers to ${found.length === 1 ? 'a type' : `${found.length} types`} it does not define:\n` +
    `${found.slice(0, 10).map((line) => `  ${line}`).join('\n')}${found.length > 10 ? `\n  and ${found.length - 10} more` : ''}\n${HELP}`);
}

/** Fields that return a union with no members: nothing codegen can type, nothing a document can read. */
function emptyUnions(schema: GraphQLSchema, sdl: string, files: readonly SchemaFile[] | undefined): SchemaError | undefined {
  const empty = new Set(Object.values(schema.getTypeMap()).filter((type) => isUnionType(type) && !type.getTypes().length).map((type) => type.name));
  if (!empty.size) return undefined;
  const found: string[] = [];
  for (const type of Object.values(schema.getTypeMap())) {
    if (!(isObjectType(type) || isInterfaceType(type)) || type.name.startsWith('__')) continue;
    for (const field of Object.values(type.getFields())) {
      const named = getNamedType(field.type).name;
      if (empty.has(named)) {
        found.push(`${place(field.astNode?.type.loc?.start, sdl, files)} - ${type.name}.${field.name} returns the union ${named}, which has no member types.`);
      }
    }
  }
  // A union of nothing no field returns concerns no document: it is one of the problems the note lists.
  if (!found.length) return undefined;
  return new SchemaError(`tactiql: ${codes.untypeableSchema} the schema has fields that return a union of no types:\n` +
    `${found.slice(0, 10).map((line) => `  ${line}`).join('\n')}${found.length > 10 ? `\n  and ${found.length - 10} more` : ''}\n` +
    'TactiQL compiles against the server\'s schema as it is, but a field of a union with no member types has no value it could type. ' +
    'Download the schema again, or give the union its members in the schema files.');
}
