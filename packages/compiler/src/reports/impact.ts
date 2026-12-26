/**
 * What a proposed schema change does to an app (`tactiql impact <next schema>`), for whoever owns the schema: which reads
 * and requests stop working, which get something else, and which changes nothing reads.
 *
 * Two parts, neither of which type-checks the app against a schema it was not written for:
 * - The two schemas compared (`schemaChanges`), each change classified from the client's side.
 * - Every request the app sends validated against both schemas (`requestFailures`). What fails against the current one
 *   is a bug of TactiQL's and is kept apart (`current`); only what fails against the next one alone counts, and each such
 *   failure belongs to the change that causes it.
 * Each change then gets its evidence: the reads (as `fieldReads` gives them, which is what `tactiql why` prints), the
 * requests that fail, the code that names the field without a request (a mutation's `patch`, an `insert` value), the key
 * fields the cache keys a type by, and the places the compiler cannot follow that may read the type (`notKnownSites`).
 * A change with none of these is safe; one whose only evidence is such a place may break, and is never called safe.
 *
 * With a persisted operations manifest instead of the source (`manifestImpact`), the requests are its documents: what
 * breaks clients already deployed, by operation and response path, without the reads.
 */
import {
  getNamedType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isUnionType,
  Kind,
  OverlappingFieldsCanBeMergedRule,
  parse,
  print,
  specifiedRules,
  TypeInfo,
  validate,
  visit,
  visitWithTypeInfo,
  type ASTNode,
  type DocumentNode,
  type FieldNode,
  type GraphQLArgument,
  type GraphQLError,
  type GraphQLInputField,
  type GraphQLNamedType,
  type GraphQLSchema,
  type GraphQLType,
  type SelectionSetNode,
} from 'graphql';
import type { Compiler } from '../compiler/compiler.ts';
import { compareNames } from '../shared/compare-names.ts';
import { fieldReads, allFieldReads, type FieldRead } from './reads.ts';
import { notKnownSites, type NotKnownSite } from './usage.ts';

export type ChangeKind =
  | 'type-removed'
  | 'type-kind'
  | 'type-added'
  | 'field-removed'
  | 'field-type'
  | 'field-nullable'
  | 'field-non-null'
  | 'field-added'
  | 'field-deprecated'
  | 'argument-removed'
  | 'argument-added'
  | 'argument-type'
  | 'argument-default'
  | 'enum-value-removed'
  | 'enum-value-added'
  | 'member-removed'
  | 'member-added'
  | 'input-field-removed'
  | 'input-field-added'
  | 'input-field-type'
  | 'directive-removed'
  | 'other';

/** A difference between the two schemas, or a request that fails against the next one for a reason no difference names (`other`). */
export interface SchemaChange {
  kind: ChangeKind;
  /** The schema coordinate: `Todo`, `Todo.text`, `Query.todos(limit:)`, `Status.DONE`, `@inContext`. */
  coordinate: string;
  /** In words, as the report says it: `Todo.text removed (Todo.title added, String!: a rename?)`. */
  description: string;
  /** The type and field whose reads it concerns: of a field, its argument, or the type itself. */
  type?: string;
  field?: string;
  argument?: string;
  /** An enum value, or a member of a union or interface. */
  value?: string;
  member?: string;
  /** An argument or input field added that is required. */
  required?: true;
  /** A loosened input type: what was accepted still is. */
  loosened?: true;
}

export type Severity = 'breaking' | 'unknown' | 'meaning' | 'deprecated' | 'safe';

/** A request that fails against the next schema and not against the current one. */
export interface RequestFailure {
  operation: string;
  /** Response keys from the operation's data to the field the failure is at; empty at the operation itself. */
  path: string[];
  /** GraphQL's message. */
  message: string;
  /** Where the request is started in the code (source mode). */
  at?: { file: string; line: number; column: number };
  /** The persisted id (manifest mode). */
  id?: string;
  /** Against the current schema: a request of a module `tactiql check` reports an error in (or of one it is built from). */
  reported?: true;
}

/** Code that names a field without a request: a mutation's `patch`, a scalar mutation's optimistic value, an `insert` value, the cache's key fields. */
export interface FieldMention {
  kind: 'patch' | 'optimistic' | 'insert' | 'key' | 'directive';
  /** Where it is written; for a key field or a directive, the config file (no line). */
  file: string;
  line?: number;
  column?: number;
  /** In words: `the patch of TodoList_markDoneMutation writes Todo.status`. */
  text: string;
}

export interface ChangeImpact {
  change: SchemaChange;
  severity: Severity;
  /** The change is one TypeScript reports in the code that does not handle it, once the schema module is generated again. */
  typescript?: true;
  /** Why its severity, in words, after the description: `3 reads, 4 requests`, `nothing fetches it`. */
  note: string;
  reads: FieldRead[];
  /** Failing requests no listed read stands for (a key field, a field an optimistic value writes), and every failure in manifest mode. */
  requests: RequestFailure[];
  mentions: FieldMention[];
  /** Places the compiler cannot follow that may read the type (severity `unknown` when nothing else is known). */
  notKnown: NotKnownSite[];
  /** Without reads to show (from a manifest): the requests that fetch the field, or a field of the enum's or union's type. */
  fetchedBy: string[];
  /** Requests that send a value of the changed input type or enum (by their variables). */
  sends: { operation: string; variables: string[]; at?: { file: string; line: number; column: number }; id?: string }[];
}

export interface ImpactReport {
  changes: ChangeImpact[];
  /** Requests that fail against the current schema already: a bug of TactiQL's, never an effect of the change. */
  current: RequestFailure[];
  /** How many requests were validated. */
  requests: number;
  notKnown: NotKnownSite[];
}

/** A request to validate: its name and document, where the code starts it, its persisted id. */
export interface ImpactDocument {
  name: string;
  document: string;
  /** The document as it is sent, where it has response keys `document` does not (`LinkedOperation.names`). */
  sent?: string;
  at?: { file: string; line: number; column: number };
  id?: string;
  /** Made from a module `tactiql check` reports an error in. */
  reported?: true;
}

const typeString = (type: GraphQLType) => String(type);
const strip = (type: GraphQLType) => (isNonNullType(type) ? type.ofType : type);

/** An output type's change, as a client reading it sees it. */
function outputChange(before: GraphQLType, after: GraphQLType): 'same' | 'nullable' | 'non-null' | 'type' {
  if (typeString(before) === typeString(after)) return 'same';
  if (typeString(strip(before)) === typeString(strip(after))) return isNonNullType(before) ? 'nullable' : 'non-null';
  return 'type';
}

/** Whether every value of input type `before` is one of `after` (a non-null made nullable, at any depth). */
function accepts(after: GraphQLType, before: GraphQLType): boolean {
  if (isNonNullType(after)) return isNonNullType(before) && accepts(after.ofType, before.ofType);
  if (isNonNullType(before)) return accepts(after, before.ofType);
  if (isListType(after)) return isListType(before) && accepts(after.ofType, before.ofType);
  return !isListType(before) && getNamedType(after)!.name === getNamedType(before)!.name;
}

const defaultOf = (value: GraphQLArgument | GraphQLInputField) => (value.astNode?.defaultValue ? print(value.astNode.defaultValue) : undefined);
const kindOf = (type: GraphQLNamedType) =>
  isObjectType(type) ? 'object type' : isInterfaceType(type) ? 'interface' : isUnionType(type) ? 'union' : isEnumType(type) ? 'enum' : isInputObjectType(type) ? 'input type' : 'scalar';

/**
 * The differences between the current schema and the next, each a change a client may see: types, fields and their
 * types, arguments and defaults, enum values, members of unions and interfaces, input fields, deprecations; and the
 * directives the config's `operationDirectives` sends that the next schema no longer declares.
 */
export function schemaChanges(current: GraphQLSchema, next: GraphQLSchema, operationDirectives: Readonly<Record<string, readonly string[]>> = {}): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const own = (type: GraphQLNamedType) => !type.name.startsWith('__');
  const before = Object.values(current.getTypeMap()).filter(own);
  const after = Object.values(next.getTypeMap()).filter(own);
  const added = after.filter((type) => !current.getType(type.name));
  for (const type of before) {
    const other = next.getType(type.name);
    if (!other) {
      // `Task` added with the fields `Todo` had: a rename, most likely.
      const fieldsOf = (each: GraphQLNamedType) => (isObjectType(each) || isInterfaceType(each) || isInputObjectType(each) ? Object.keys(each.getFields()).sort().join(',') : undefined);
      const same = added.filter((each) => kindOf(each) === kindOf(type) && fieldsOf(each) !== undefined && fieldsOf(each) === fieldsOf(type));
      const rename = same.length === 1 ? ` (${same[0]!.name} added with the same fields: a rename?)` : '';
      changes.push({ kind: 'type-removed', coordinate: type.name, type: type.name, description: `${type.name} removed${rename}` });
      continue;
    }
    if (kindOf(type) !== kindOf(other)) {
      changes.push({ kind: 'type-kind', coordinate: type.name, type: type.name, description: `${type.name}: ${kindOf(type)} → ${kindOf(other)}` });
      continue;
    }
    if ((isObjectType(type) || isInterfaceType(type)) && (isObjectType(other) || isInterfaceType(other))) {
      const fields = type.getFields();
      const nextFields = other.getFields();
      for (const field of Object.values(fields)) {
        const coordinate = `${type.name}.${field.name}`;
        const changed = nextFields[field.name];
        if (!changed) {
          // One field of the type gone and one added with its type: a rename, most likely (two of either: no guess).
          const candidates = Object.values(nextFields).filter((each) => !fields[each.name] && typeString(each.type) === typeString(field.type));
          const gone = Object.values(fields).filter((each) => !nextFields[each.name] && typeString(each.type) === typeString(field.type));
          const rename = candidates.length === 1 && gone.length === 1 ? ` (${type.name}.${candidates[0]!.name} added, ${typeString(field.type)}: a rename?)` : '';
          changes.push({ kind: 'field-removed', coordinate, type: type.name, field: field.name, description: `${coordinate} removed${rename}` });
          continue;
        }
        const output = outputChange(field.type, changed.type);
        if (output === 'type') changes.push({ kind: 'field-type', coordinate, type: type.name, field: field.name, description: `${coordinate}: ${typeString(field.type)} → ${typeString(changed.type)}` });
        if (output === 'nullable') changes.push({ kind: 'field-nullable', coordinate, type: type.name, field: field.name, description: `${coordinate}: ${typeString(field.type)} → ${typeString(changed.type)}, may be null` });
        if (output === 'non-null') changes.push({ kind: 'field-non-null', coordinate, type: type.name, field: field.name, description: `${coordinate}: ${typeString(field.type)} → ${typeString(changed.type)}` });
        if (field.deprecationReason == null && changed.deprecationReason != null) {
          changes.push({ kind: 'field-deprecated', coordinate, type: type.name, field: field.name, description: `${coordinate} deprecated: ${changed.deprecationReason}` });
        }
        for (const argument of field.args) {
          const at = `${coordinate}(${argument.name}:)`;
          const nextArgument = changed.args.find((each) => each.name === argument.name);
          const base = { type: type.name, field: field.name, argument: argument.name, coordinate: at };
          if (!nextArgument) {
            changes.push({ ...base, kind: 'argument-removed', description: `${at} removed` });
            continue;
          }
          if (typeString(argument.type) !== typeString(nextArgument.type)) {
            const loosened = accepts(nextArgument.type, argument.type);
            changes.push({ ...base, kind: 'argument-type', description: `${at}: ${typeString(argument.type)} → ${typeString(nextArgument.type)}`, ...(loosened ? { loosened: true as const } : {}) });
          }
          const was = defaultOf(argument);
          const is = defaultOf(nextArgument);
          if (was !== is) changes.push({ ...base, kind: 'argument-default', description: `${at} defaults to ${is ?? 'nothing'} (was ${was ?? 'nothing'})` });
        }
        for (const argument of changed.args) {
          if (field.args.some((each) => each.name === argument.name)) continue;
          const at = `${coordinate}(${argument.name}:)`;
          const required = isNonNullType(argument.type) && defaultOf(argument) === undefined;
          changes.push({
            kind: 'argument-added', coordinate: at, type: type.name, field: field.name, argument: argument.name,
            description: `${at} added${required ? `, required (${typeString(argument.type)})` : ''}`, ...(required ? { required: true as const } : {}),
          });
        }
      }
      for (const field of Object.values(nextFields)) {
        if (!fields[field.name]) changes.push({ kind: 'field-added', coordinate: `${type.name}.${field.name}`, type: type.name, field: field.name, description: `${type.name}.${field.name} added` });
      }
    }
    // A member a union or interface loses (or gains): `Todo` no longer a `SearchResult`.
    const members = (schema: GraphQLSchema, name: string) => {
      const named = schema.getType(name);
      return isUnionType(named) || isInterfaceType(named) ? schema.getPossibleTypes(named).map((each) => each.name) : [];
    };
    if (isUnionType(type) || isInterfaceType(type)) {
      const was = members(current, type.name);
      const is = members(next, type.name);
      for (const member of was.filter((each) => !is.includes(each))) changes.push({ kind: 'member-removed', coordinate: type.name, type: type.name, member, description: `${member} is no longer a ${type.name}` });
      for (const member of is.filter((each) => !was.includes(each))) changes.push({ kind: 'member-added', coordinate: type.name, type: type.name, member, description: `${member} is now a ${type.name}` });
    }
    if (isEnumType(type) && isEnumType(other)) {
      const values = type.getValues().map((each) => each.name);
      const nextValues = other.getValues().map((each) => each.name);
      for (const value of values.filter((each) => !nextValues.includes(each))) changes.push({ kind: 'enum-value-removed', coordinate: `${type.name}.${value}`, type: type.name, value, description: `${type.name}.${value} removed` });
      for (const value of nextValues.filter((each) => !values.includes(each))) changes.push({ kind: 'enum-value-added', coordinate: `${type.name}.${value}`, type: type.name, value, description: `${type.name}.${value} added` });
    }
    if (isInputObjectType(type) && isInputObjectType(other)) {
      const fields = type.getFields();
      const nextFields = other.getFields();
      for (const field of Object.values(fields)) {
        const coordinate = `${type.name}.${field.name}`;
        const changed = nextFields[field.name];
        if (!changed) changes.push({ kind: 'input-field-removed', coordinate, type: type.name, field: field.name, description: `${coordinate} removed` });
        else if (typeString(field.type) !== typeString(changed.type)) {
          const loosened = accepts(changed.type, field.type);
          changes.push({ kind: 'input-field-type', coordinate, type: type.name, field: field.name, description: `${coordinate}: ${typeString(field.type)} → ${typeString(changed.type)}`, ...(loosened ? { loosened: true as const } : {}) });
        }
      }
      for (const field of Object.values(nextFields)) {
        if (fields[field.name]) continue;
        const required = isNonNullType(field.type) && defaultOf(field) === undefined;
        changes.push({
          kind: 'input-field-added', coordinate: `${type.name}.${field.name}`, type: type.name, field: field.name,
          description: `${type.name}.${field.name} added${required ? `, required (${typeString(field.type)})` : ''}`, ...(required ? { required: true as const } : {}),
        });
      }
    }
  }
  for (const type of added) changes.push({ kind: 'type-added', coordinate: type.name, type: type.name, description: `${type.name} added` });
  for (const [name, args] of Object.entries(operationDirectives)) {
    const was = current.getDirective(name);
    const is = next.getDirective(name);
    if (was && !is) changes.push({ kind: 'directive-removed', coordinate: `@${name}`, description: `@${name} removed` });
    else if (was && is) {
      for (const arg of args) {
        if (was.args.some((each) => each.name === arg) && !is.args.some((each) => each.name === arg)) {
          changes.push({ kind: 'directive-removed', coordinate: `@${name}(${arg}:)`, argument: arg, description: `@${name}(${arg}:) removed` });
        }
      }
    }
  }
  return changes;
}

/** A failure of one request against one schema, before it is matched to a change. */
interface Failure extends RequestFailure {
  /** The field it is at (`Todo.text`, by the current schema), and the argument when it is at one. */
  coordinate?: string;
  argument?: string;
  /** A type it names where no field is: a variable's type, a fragment's type condition. */
  typeName?: string;
  key: string;
}

/** Each request's fields: the coordinate each field node has (by the current schema) and the response paths it is at. */
interface DocumentMap {
  document: DocumentNode;
  /** Every node under a field, to the field (a field to itself). */
  owner: Map<ASTNode, FieldNode>;
  /** The argument a node is in (its value, an object field in it). */
  argumentOf: Map<ASTNode, string>;
  /** Nodes of directives: not the server's business here (`@include`, `@defer`, the config's), see `operationDirectives`. */
  directives: Set<ASTNode>;
  coordinate: Map<FieldNode, string>;
  paths: Map<FieldNode, string[][]>;
  /** The fields it selects, by coordinate (`Todo.text`), with the arguments each selection gives. */
  selects: Map<string, string[][]>;
  /** The input types and enums its variables carry, at any depth: by variable name. */
  carries: Map<string, Set<string>>;
}

function mapDocument(schema: GraphQLSchema, document: DocumentNode): DocumentMap {
  const owner = new Map<ASTNode, FieldNode>();
  const argumentOf = new Map<ASTNode, string>();
  const directives = new Set<ASTNode>();
  const coordinate = new Map<FieldNode, string>();
  const selects = new Map<string, string[][]>();
  const info = new TypeInfo(schema);
  visit(document, visitWithTypeInfo(info, {
    enter(node, _key, parent, _path, ancestors) {
      // (`ancestors` leaves out the node's own parent.)
      const chain = ([...ancestors, parent] as readonly (ASTNode | readonly ASTNode[] | undefined)[]).filter((each): each is ASTNode => !!each && !Array.isArray(each) && typeof (each as ASTNode).kind === 'string');
      if (node.kind === Kind.DIRECTIVE || chain.some((each) => each.kind === Kind.DIRECTIVE)) directives.add(node);
      const field = node.kind === Kind.FIELD ? node : [...chain].reverse().find((each): each is FieldNode => each.kind === Kind.FIELD);
      if (field) owner.set(node, field);
      const argument = node.kind === Kind.ARGUMENT ? node : [...chain].reverse().find((each) => each.kind === Kind.ARGUMENT);
      if (argument && argument.kind === Kind.ARGUMENT) argumentOf.set(node, argument.name.value);
      if (node.kind === Kind.FIELD) {
        const parent = info.getParentType();
        if (parent && !node.name.value.startsWith('__')) {
          const at = `${parent.name}.${node.name.value}`;
          coordinate.set(node, at);
          (selects.get(at) ?? selects.set(at, []).get(at)!).push((node.arguments ?? []).map((each) => each.name.value));
        }
      }
    },
  }));
  // Response paths, through fragment spreads.
  const fragments = new Map(document.definitions.flatMap((definition) => (definition.kind === Kind.FRAGMENT_DEFINITION ? [[definition.name.value, definition] as const] : [])));
  const paths = new Map<FieldNode, string[][]>();
  const walk = (set: SelectionSetNode, path: string[], seen: ReadonlySet<string>) => {
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        const at = [...path, selection.alias?.value ?? selection.name.value];
        (paths.get(selection) ?? paths.set(selection, []).get(selection)!).push(at);
        if (selection.selectionSet) walk(selection.selectionSet, at, seen);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) walk(selection.selectionSet, path, seen);
      else if (!seen.has(selection.name.value)) {
        const fragment = fragments.get(selection.name.value);
        if (fragment) walk(fragment.selectionSet, path, new Set([...seen, selection.name.value]));
      }
    }
  };
  const carries = new Map<string, Set<string>>();
  for (const definition of document.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
    walk(definition.selectionSet, [], new Set());
    for (const variable of definition.variableDefinitions ?? []) {
      const found = new Set<string>();
      const reach = (name: string) => {
        if (found.has(name)) return;
        found.add(name);
        const type = schema.getType(name);
        if (isInputObjectType(type)) for (const field of Object.values(type.getFields())) reach(getNamedType(field.type)!.name);
      };
      let type = variable.type;
      while (type.kind !== Kind.NAMED_TYPE) type = type.type;
      reach(type.name.value);
      carries.set(variable.variable.name.value, found);
    }
  }
  return { document, owner, argumentOf, directives, coordinate, paths, selects, carries };
}

/** Each failure of a request against a schema, at the field (and argument) or type it names, without the directives. */
function failuresOf(schema: GraphQLSchema, request: ImpactDocument, map: DocumentMap): Failure[] {
  let errors: readonly GraphQLError[];
  try {
    // Fields that types return differently are sent under keys of their own (see own-names.ts): whether those can be
    // merged is asked of the document as it is sent, and the rest of the one that has them by name.
    errors = request.sent === undefined ? validate(schema, map.document) : [
      ...validate(schema, map.document, specifiedRules.filter((rule) => rule !== OverlappingFieldsCanBeMergedRule)),
      ...validate(schema, parse(request.sent), [OverlappingFieldsCanBeMergedRule]),
    ];
  } catch (error) {
    return [{ operation: request.name, path: [], message: (error as Error).message, key: (error as Error).message }];
  }
  const failures: Failure[] = [];
  for (const error of errors) {
    // The node in a field where there is one (a variable's use, not its definition).
    const node = error.nodes?.find((each) => map.owner.has(each)) ?? error.nodes?.[0];
    if (node && map.directives.has(node)) continue;
    const field = node ? map.owner.get(node) : undefined;
    const argument = node ? map.argumentOf.get(node) : undefined;
    const named = node?.kind === Kind.NAMED_TYPE ? node.name.value
      : node?.kind === Kind.VARIABLE_DEFINITION ? (() => { let type = node.type; while (type.kind !== Kind.NAMED_TYPE) type = type.type; return type.name.value; })()
      : (node?.kind === Kind.INLINE_FRAGMENT || node?.kind === Kind.FRAGMENT_DEFINITION) ? node.typeCondition?.name.value : undefined;
    const paths = field ? map.paths.get(field) ?? [[]] : [[]];
    // graphql's suggestion names a field of the schema at hand: the same failure against the current and the next schema
    // would differ by it, and against the next schema it points at what the change took away.
    const message = error.message.replace(/ Did you mean .*\?$/, '');
    for (const path of paths) {
      const failure: Failure = {
        operation: request.name, path, message,
        ...(request.at ? { at: request.at } : {}), ...(request.id ? { id: request.id } : {}),
        ...(field && map.coordinate.get(field) ? { coordinate: map.coordinate.get(field)! } : {}),
        ...(argument ? { argument } : {}),
        ...(named && !field ? { typeName: named } : {}),
        key: `${message}|${path.join('.')}|${(error.locations ?? []).map((each) => `${each.line}:${each.column}`).join(',')}`,
      };
      failures.push(failure);
    }
  }
  return failures;
}

/** The change a request's failure against the next schema comes from, by what GraphQL's message and its place name. */
function changeOf(failure: Failure, changes: readonly SchemaChange[]): SchemaChange | undefined {
  const find = (kinds: readonly ChangeKind[], coordinate: string) => changes.find((each) => kinds.includes(each.kind) && each.coordinate === coordinate);
  const message = failure.message;
  let match: RegExpExecArray | null;
  if ((match = /^Value "(\w+)" does not exist in "(\w+)" enum/.exec(message))) {
    const found = find(['enum-value-removed'], `${match[2]}.${match[1]}`);
    if (found) return found;
  }
  if ((match = /^Field "(\w+)\.(\w+)" of required type "[^"]+" was not provided/.exec(message) ?? /^Expected value of type "(\w+)!?" to include required field "(\w+)"/.exec(message))) {
    const found = find(['input-field-added'], `${match[1]}.${match[2]}`);
    if (found) return found;
  }
  // (`Expected value of type "I" not to include unknown field "b"` in graphql 17; `Field "b" is not defined by type "I"` before.)
  const unknown = /^Expected value of type "(\w+)!?" not to include unknown field "(\w+)"/.exec(message)?.slice(1) ?? /^Field "(\w+)" is not defined by type "(\w+)"/.exec(message)?.slice(1).reverse();
  if (unknown) {
    const found = find(['input-field-removed'], unknown.join('.'));
    if (found) return found;
  }
  if ((match = /^Fragment (?:"\w+" )?cannot be spread here as objects of type "(\w+)" can never be of type "(\w+)"/.exec(message))) {
    const found = changes.find((each) => each.kind === 'member-removed' && (each.member === match![2] || each.member === match![1]) && (each.type === match![1] || each.type === match![2]));
    if (found) return found;
  }
  if (failure.typeName) {
    const found = find(['type-removed', 'type-kind'], failure.typeName);
    if (found) return found;
  }
  if (failure.coordinate) {
    // (`Argument "Query.search(first:)" of type "Int!" is required` in graphql 17; `Field "search" argument "first" ...` before.)
    const argument = failure.argument ?? /[Aa]rgument "(?:[\w.]+\()?(\w+)(?::\))?" of type "[^"]+" is required/.exec(message)?.[1];
    if (argument) {
      const found = find(['argument-added', 'argument-removed', 'argument-type'], `${failure.coordinate}(${argument}:)`);
      if (found) return found;
      // An input field or enum value inside the argument's value: the input type's change.
      const input = changes.find((each) => (each.kind === 'input-field-type' || each.kind === 'input-field-removed' || each.kind === 'input-field-added' || each.kind === 'enum-value-removed' || each.kind === 'type-removed') && message.includes(`"${each.type}`));
      if (input) return input;
    }
    const found = find(['field-removed', 'field-type', 'field-nullable'], failure.coordinate) ??
      find(['type-removed', 'type-kind'], failure.coordinate.slice(0, failure.coordinate.indexOf('.')));
    if (found) return found;
    // A field whose type became another: its selection fails at the field's own fields.
    const typeChanged = changes.find((each) => (each.kind === 'type-removed' || each.kind === 'type-kind') && message.includes(`"${each.type}"`));
    if (typeChanged) return typeChanged;
  }
  return undefined;
}

/** What each request fails on against the current and the next schema: the failures new with the next, by change, and those of the current. */
export function requestFailures(current: GraphQLSchema, next: GraphQLSchema, requests: readonly ImpactDocument[], changes: SchemaChange[]): {
  byChange: Map<SchemaChange, RequestFailure[]>;
  current: RequestFailure[];
  maps: Map<ImpactDocument, DocumentMap>;
} {
  const byChange = new Map<SchemaChange, RequestFailure[]>();
  const currentFailures: RequestFailure[] = [];
  const maps = new Map<ImpactDocument, DocumentMap>();
  const strip = ({ key: _key, coordinate: _coordinate, argument: _argument, typeName: _typeName, ...failure }: Failure): RequestFailure => failure;
  for (const request of requests) {
    let document: DocumentNode;
    try {
      document = parse(request.document);
    } catch (error) {
      currentFailures.push({ operation: request.name, path: [], message: `not GraphQL: ${(error as Error).message}`, ...(request.at ? { at: request.at } : {}), ...(request.id ? { id: request.id } : {}) });
      continue;
    }
    const map = mapDocument(current, document);
    maps.set(request, map);
    const before = failuresOf(current, request, map);
    currentFailures.push(...before.map((failure) => ({ ...strip(failure), ...(request.reported ? { reported: true as const } : {}) })));
    const known = new Set(before.map((failure) => failure.key));
    for (const failure of failuresOf(next, request, map)) {
      if (known.has(failure.key)) continue;
      let change = changeOf(failure, changes);
      if (!change) {
        // A failure no difference explains: said as GraphQL says it, under the field it is at.
        const coordinate = failure.coordinate ?? failure.typeName ?? request.name;
        change = changes.find((each) => each.kind === 'other' && each.coordinate === coordinate && each.description.endsWith(failure.message));
        if (!change) {
          change = { kind: 'other', coordinate, description: `${coordinate}: ${failure.message}` };
          changes.push(change);
        }
      }
      (byChange.get(change) ?? byChange.set(change, []).get(change)!).push(strip(failure));
    }
  }
  return { byChange, current: currentFailures, maps };
}

const RANK: Record<Severity, number> = { breaking: 0, unknown: 1, meaning: 2, deprecated: 3, safe: 4 };
const firstSentence = (message: string) => /^[\s\S]*?[.!?](?=\s|$)/.exec(message)?.[0] ?? message;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
/** What the code writes into the cache: a patch, an optimistic value, an insert value. */
const isWrite = (mention: FieldMention) => mention.kind === 'patch' || mention.kind === 'optimistic' || mention.kind === 'insert';

/** What the requests and the code show of each change: the evidence, then its severity (see the module's comment). */
function classify(
  changes: readonly SchemaChange[],
  current: GraphQLSchema,
  failures: Map<SchemaChange, RequestFailure[]>,
  maps: Map<ImpactDocument, DocumentMap>,
  source: {
    readsOf: (coordinate: string) => FieldRead[];
    mentionsOf: (change: SchemaChange) => FieldMention[];
    notKnown: readonly NotKnownSite[];
  } | undefined,
): ChangeImpact[] {
  // What the requests select, by coordinate, and the abstract types they select through.
  const selected = new Map<string, string[][]>();
  for (const map of maps.values()) for (const [coordinate, args] of map.selects) (selected.get(coordinate) ?? selected.set(coordinate, []).get(coordinate)!).push(...args);
  const fetched = (type: string, field: string) => {
    const named = current.getType(type);
    const related = isObjectType(named) ? named.getInterfaces().map((each) => each.name) : isInterfaceType(named) ? current.getPossibleTypes(named).map((each) => each.name) : [];
    return [type, ...related].some((each) => selected.has(`${each}.${field}`));
  };
  const typeFetched = (type: string) => [...selected.keys()].some((each) => each.startsWith(`${type}.`)) ||
    [...selected.keys()].some((each) => {
      const [parent, field] = each.split('.') as [string, string];
      const named = current.getType(parent);
      return (isObjectType(named) || isInterfaceType(named)) && getNamedType(named.getFields()[field]?.type ?? named)?.name === type;
    });
  // Fields whose type is the enum or type, for an enum value's or a member's change.
  const fieldsOfType = (type: string) => Object.values(current.getTypeMap()).flatMap((each) =>
    (isObjectType(each) || isInterfaceType(each)) && !each.name.startsWith('__') ? Object.values(each.getFields()).filter((field) => getNamedType(field.type)!.name === type).map((field) => `${each.name}.${field.name}`) : []);
  const sendsOf = (type: string) => {
    const sends: ChangeImpact['sends'] = [];
    for (const [request, map] of maps) {
      const variables = [...map.carries].filter(([, carried]) => carried.has(type)).map(([name]) => `$${name}`);
      if (variables.length) sends.push({ operation: request.name, variables, ...(request.at ? { at: request.at } : {}), ...(request.id ? { id: request.id } : {}) });
    }
    return sends;
  };
  const related = (type: string) => {
    const named = current.getType(type);
    return isObjectType(named) ? named.getInterfaces().map((each) => each.name) : isInterfaceType(named) ? current.getPossibleTypes(named).map((each) => each.name) : [];
  };
  const unknownOf = (type: string | undefined) => !type || !source ? [] : source.notKnown.filter((site) => site.types.includes(type) || site.types.some((each) => related(type).includes(each)));

  const impacts: ChangeImpact[] = [];
  for (const change of changes) {
    const failed = failures.get(change) ?? [];
    const { kind, type = '', field, argument } = change;
    let reads: FieldRead[] = [];
    let mentions: FieldMention[] = [];
    let sends: ChangeImpact['sends'] = [];
    let typescript = false;
    if (source && field && (kind.startsWith('field-') || kind.startsWith('argument-')) && current.getType(type)) {
      const all = source.readsOf(`${type}.${field}`);
      reads = kind === 'argument-added' ? (change.required ? all.filter((read) => !read.arguments.includes(argument!)) : [])
        : kind === 'argument-default' ? all.filter((read) => !read.arguments.includes(argument!))
        : kind === 'argument-removed' || kind === 'argument-type' ? all.filter((read) => read.arguments.includes(argument!))
        : kind === 'field-added' || kind === 'field-non-null' ? []
        : all;
    }
    // An argument's change that fails some requests: the reads of those (a literal the next type takes still works).
    if (failed.length && kind.startsWith('argument-')) {
      const failing = new Set(failed.map((failure) => `${failure.operation}|${failure.path.join('.')}`));
      reads = reads.filter((read) => read.operations.some((operation) => failing.has(`${operation.name}|${operation.path.join('.')}`)));
    }
    if (source && (kind === 'type-removed' || kind === 'type-kind')) {
      const named = current.getType(type);
      if (isObjectType(named) || isInterfaceType(named)) reads = Object.keys(named.getFields()).flatMap((each) => source.readsOf(`${type}.${each}`));
    }
    if (source && (kind === 'enum-value-removed' || kind === 'enum-value-added')) reads = fieldsOfType(type).flatMap((each) => source.readsOf(each));
    // A member a union or interface loses: the reads of the member's fields below the requests that fail there.
    if (source && kind === 'member-removed' && failed.length) {
      const named = current.getType(change.member!);
      const under = (read: FieldRead) => read.on === change.member && read.operations.some((operation) =>
        failed.some((failure) => failure.operation === operation.name && failure.path.every((key, index) => operation.path[index] === key)));
      if (isObjectType(named) || isInterfaceType(named)) reads = Object.keys(named.getFields()).flatMap((each) => source.readsOf(`${change.member}.${each}`)).filter(under);
    }
    if (source) mentions = source.mentionsOf(change);
    if (kind === 'enum-value-removed' || kind.startsWith('input-field-') || kind === 'type-removed' || kind === 'type-kind') {
      sends = sendsOf(type);
    }
    // The failures no listed read stands for: a key field, a field an optimistic value writes, any in manifest mode.
    const covered = new Set(reads.flatMap((read) => read.operations.map((operation) => `${operation.name}|${operation.path.join('.')}`)));
    const requests = failed.filter((failure) => !covered.has(`${failure.operation}|${failure.path.join('.')}`));
    const dedupe = new Set<string>();
    const shown = requests.filter((failure) => {
      const id = `${failure.operation}|${failure.path.join('.')}|${failure.message}`;
      if (dedupe.has(id)) return false;
      dedupe.add(id);
      return true;
    });
    const isFetched = field ? fetched(type, field) : type ? typeFetched(type) : false;
    let severity: Severity = 'safe';
    let note = '';
    const evidence = [
      ...(reads.length ? [count(reads.length, 'read')] : []),
      ...(failed.length ? [count(new Set(failed.map((each) => each.operation)).size, 'request')] : []),
      ...(mentions.some(isWrite) ? [count(mentions.filter(isWrite).length, 'write')] : []),
      ...(mentions.some((each) => each.kind === 'key') ? ['a key field'] : []),
      ...(mentions.some((each) => each.kind === 'directive') ? ['sent by the config'] : []),
    ];
    switch (kind) {
      case 'type-removed':
      case 'type-kind':
      case 'field-removed':
      case 'other':
        if (failed.length || reads.length || mentions.length || (kind !== 'field-removed' && sends.length)) severity = 'breaking';
        break;
      case 'field-type':
        if (failed.length || mentions.some((each) => each.kind === 'key')) severity = 'breaking';
        else if (reads.length || isFetched) {
          severity = 'meaning';
          typescript = true;
        }
        break;
      case 'field-nullable':
        if (failed.length) severity = 'breaking';
        else if (reads.length || isFetched) {
          severity = 'meaning';
          typescript = true;
        }
        break;
      case 'argument-added':
        if (failed.length) severity = 'breaking';
        break;
      case 'argument-removed':
        if (failed.length) severity = 'breaking';
        break;
      case 'argument-type':
        if (failed.length) severity = 'breaking';
        else if (!change.loosened && (reads.length || (selected.get(`${type}.${field}`) ?? []).some((args) => args.includes(argument!)))) severity = 'meaning';
        break;
      case 'argument-default': {
        const omitted = (selected.get(`${type}.${field}`) ?? []).some((args) => !args.includes(argument!));
        if (omitted || reads.length) severity = 'meaning';
        break;
      }
      case 'enum-value-removed':
        if (failed.length) severity = 'breaking';
        else if (reads.length || sends.length) {
          severity = 'meaning';
          typescript = true;
        } else if (fieldsOfType(type).some((each) => selected.has(each))) severity = 'meaning';
        break;
      case 'enum-value-added':
        if (reads.length || fieldsOfType(type).some((each) => selected.has(each))) severity = 'meaning';
        break;
      case 'member-removed':
        if (failed.length) severity = 'breaking';
        else if (typeFetched(type)) {
          severity = 'meaning';
          typescript = true;
        }
        break;
      case 'member-added':
        if (typeFetched(type)) severity = 'meaning';
        break;
      case 'input-field-removed':
      case 'input-field-added':
        if (failed.length || (sends.length && (kind === 'input-field-removed' || change.required))) {
          severity = 'breaking';
          typescript = true;
        }
        break;
      case 'input-field-type':
        if (failed.length || (sends.length && !change.loosened)) {
          severity = 'breaking';
          typescript = true;
        } else if (sends.length) severity = 'safe';
        break;
      case 'field-deprecated':
        if (reads.length || isFetched) severity = 'deprecated';
        break;
      case 'directive-removed':
        if (mentions.length || failed.length) severity = 'breaking';
        break;
      default:
        break;
    }
    // Never safe over a place the compiler cannot follow that may read the type: it may break.
    const notKnown = severity === 'safe' && ['type-removed', 'type-kind', 'field-removed', 'field-type', 'field-nullable'].includes(kind) ? unknownOf(type) : [];
    if (notKnown.length) severity = 'unknown';
    const written = notKnown.filter((site) => site.writes).length;
    const read = notKnown.length - written;
    note = severity === 'unknown' ? `may be ${[read ? `read at ${count(read, 'place')}` : '', written ? `written at ${count(written, 'place')}` : ''].filter(Boolean).join(' and ')} the compiler cannot follow`
      : severity === 'safe' ? (isFetched ? '' : kind.endsWith('-added') ? '' : 'nothing fetches it')
      : [...evidence, ...(sends.length ? [count(sends.length, 'request') + ` sending ${type}`] : [])].join(', ');
    // Without the source, what shows a change that fails no request: the requests that fetch what it changes.
    const fetchers = !source && (severity === 'meaning' || severity === 'deprecated')
      ? [...maps].filter(([, map]) => {
        const coordinates = field ? [type, ...related(type)].map((each) => `${each}.${field}`) : fieldsOfType(type);
        return coordinates.some((each) => map.selects.has(each)) || (!field && [...map.selects.keys()].some((each) => each.startsWith(`${type}.`)));
      }).map(([request]) => request.name)
      : [];
    if (fetchers.length && !note) note = count(new Set(fetchers).size, 'request');
    impacts.push({
      // Without the source there is no code for TypeScript to report.
      change, severity, ...(typescript && source ? { typescript: true as const } : {}), note, reads, requests: shown, mentions, notKnown, fetchedBy: [...new Set(fetchers)].sort(),
      sends: severity === 'safe' ? [] : sends,
    });
  }
  return impacts.sort((a, b) => RANK[a.severity] - RANK[b.severity] || compareNames(a.change.coordinate, b.change.coordinate) || compareNames(a.change.kind, b.change.kind));
}

/** Line and column (1-based) of an offset in a text. */
function lineColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  return { line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
}

/**
 * What the next schema does to the project the compiler is of (see the module's comment): its requests, its reads,
 * what its code names without a request, its config's key fields and directives, and the places it cannot follow.
 */
export function projectImpact(compiler: Compiler, next: GraphQLSchema): ImpactReport {
  const current = compiler.schema.schema;
  const checked = compiler.check();
  const index = allFieldReads(compiler);
  const notKnown = notKnownSites(compiler, checked.diagnostics, index);
  const ir = new Map<string, NonNullable<ReturnType<Compiler['analyze']>>>();
  const analysisOf = (file: string) => {
    if (!ir.has(file)) {
      const analysis = compiler.analyze(file);
      if (analysis) ir.set(file, analysis);
    }
    return ir.get(file);
  };
  const failing = new Set(checked.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').map((diagnostic) => diagnostic.file));
  const requests: ImpactDocument[] = checked.operations.map((operation) => {
    const analysis = analysisOf(operation.file);
    const start = analysis?.operations.find((each) => each.name === operation.name)?.start;
    const reported = operation.diagnostics.some((diagnostic) => diagnostic.severity === 'error') || failing.has(operation.file) || operation.dependencies.some((file) => failing.has(file));
    return {
      name: operation.name, document: operation.document, ...(operation.names ? { sent: operation.sent } : {}),
      ...(analysis && start !== undefined ? { at: { file: operation.file, ...lineColumn(analysis.sourceText, start) } } : {}),
      ...(reported ? { reported: true as const } : {}),
    };
  });
  const changes = schemaChanges(current, next, compiler.config.operationDirectives);
  const { byChange, current: failingNow, maps } = requestFailures(current, next, requests, changes);

  const objectTypes = Object.values(current.getTypeMap())
    .filter((type) => isObjectType(type) && !type.name.startsWith('__') && type !== current.getMutationType() && type !== current.getSubscriptionType())
    .map((type) => type.name).sort();
  // What the code names without a request: each mutation's `patch` and `insert` value, and the optimistic value of one
  // that returns a scalar (it selects nothing), by type and field.
  const written: { type: string; field: string; mention: FieldMention }[] = [];
  for (const operation of checked.operations) {
    const analysis = analysisOf(operation.file);
    const own = analysis?.operations.find((each) => each.name === operation.name);
    if (!analysis || !own) continue;
    const call = lineColumn(analysis.sourceText, own.start);
    for (const [type, fields] of Object.entries(own.patchWrites ?? {})) {
      for (const field of fields) {
        written.push({ type, field, mention: { kind: 'patch', file: operation.file, ...call, text: `the patch of ${operation.name} writes ${type}.${field}` } });
      }
    }
    for (const [type, fields] of Object.entries(own.optimisticWrites ?? {})) {
      for (const field of fields) {
        written.push({ type, field, mention: { kind: 'optimistic', file: operation.file, ...call, text: `the optimistic value of ${operation.name} writes ${type}.${field}` } });
      }
    }
    const objects = (own.inserts ?? []).flatMap((check) => check.values);
    const visitObject = (object: (typeof objects)[number]) => {
      for (const [field, below] of object.fields) {
        written.push({ type: object.type, field, mention: { kind: 'insert', file: operation.file, ...lineColumn(analysis.sourceText, object.start), text: `the insert value of ${operation.name} writes ${object.type}.${field}` } });
        below.forEach(visitObject);
      }
    };
    objects.forEach(visitObject);
    // A value it refused may write a field of any object type: never safe over it.
    for (const range of own.writesNotKnown ?? []) {
      const error = checked.diagnostics.find((each) => each.file === operation.file && each.severity === 'error' && each.start >= range.start && each.end <= range.end);
      const text = analysis.sourceText.slice(range.start, range.end).replace(/\s+/g, ' ');
      notKnown.push({
        file: operation.file, ...lineColumn(analysis.sourceText, range.start), text: text.length > 80 ? `${text.slice(0, 77)}...` : text,
        code: error?.code ?? '', message: `the ${range.option === 'patch' ? 'patch' : 'optimistic value'} of ${operation.name}, refused: ${error ? firstSentence(error.message) : 'the compiler cannot see which fields it writes.'}`,
        types: objectTypes, writes: true,
      });
    }
  }
  const config = compiler.config;
  const configFile = config.configFile ?? config.root;
  const fetchedTypes = new Set([...maps.values()].flatMap((map) => [...map.selects.keys()].map((each) => each.slice(0, each.indexOf('.')))));
  const mentionsOf = (change: SchemaChange): FieldMention[] => {
    const mentions: FieldMention[] = [];
    if (change.kind === 'directive-removed') {
      mentions.push({ kind: 'directive', file: configFile, text: `the config's operationDirectives sends ${change.coordinate}` });
      return mentions;
    }
    if ((change.kind !== 'field-removed' && change.kind !== 'field-type' && change.kind !== 'type-removed') || !change.type) return mentions;
    const fields = change.kind === 'type-removed' ? undefined : change.field;
    for (const each of written) if (each.type === change.type && (fields === undefined || each.field === fields)) mentions.push(each.mention);
    // A key field of a type the requests fetch: the cache finds its objects by it.
    if (change.kind === 'field-removed' && fetchedTypes.has(change.type) && compiler.identityOf(change.type).includes(change.field!)) {
      const from = config.keys[change.type] ? `keys.${change.type}` : 'keyFields';
      mentions.push({ kind: 'key', file: configFile, text: `the cache keys ${change.type} by ${compiler.identityOf(change.type).join(', ')} (${from})` });
    }
    return mentions;
  };
  const readsCache = new Map<string, FieldRead[]>();
  const readsOf = (coordinate: string) => {
    if (!readsCache.has(coordinate)) {
      let reads: FieldRead[] = [];
      try {
        reads = fieldReads(compiler, coordinate);
      } catch {
        reads = [];
      }
      readsCache.set(coordinate, reads);
    }
    return readsCache.get(coordinate)!;
  };
  return {
    changes: classify(changes, current, byChange, maps, { readsOf, mentionsOf, notKnown }),
    current: failingNow,
    requests: requests.length,
    notKnown,
  };
}

/**
 * What the next schema does to the requests of persisted operations manifests (`{ id: document }`), with no source: each
 * document validated against both schemas. Any GraphQL text works, whatever version of TactiQL wrote it.
 */
export function manifestImpact(current: GraphQLSchema, next: GraphQLSchema, manifests: readonly Readonly<Record<string, string>>[]): ImpactReport {
  const requests: ImpactDocument[] = [];
  const seen = new Set<string>();
  for (const manifest of manifests) {
    for (const [id, document] of Object.entries(manifest)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const name = /\b(?:query|mutation|subscription)\s+([_A-Za-z]\w*)/.exec(document)?.[1] ?? `operation ${id.slice(0, 12)}`;
      requests.push({ name, document, id });
    }
  }
  const changes = schemaChanges(current, next);
  const { byChange, current: failingNow, maps } = requestFailures(current, next, requests, changes);
  return { changes: classify(changes, current, byChange, maps, undefined), current: failingNow, requests: requests.length, notKnown: [] };
}
