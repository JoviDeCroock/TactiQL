/**
 * `remove:` and `insert:`, next to `optimistic`: the types a mutation call's `remove` names
 * and the list its `insert.into` names, with the object `insert` shows checked against what
 * that list's items read. Moved from optimistic.ts unchanged; it uses optimistic.ts's
 * readers of the literal (`OptimisticHost`, `keyFieldsOf`, `listItems`, `alternatives`).
 */
import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isCompositeType,
  isListType,
  isObjectType,
  parseValue,
  valueFromASTUntyped,
  type GraphQLField,
  type GraphQLOutputType,
} from 'graphql';
import type { Ast } from '../checker/backend.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import {
  createSelectionSet,
  type Argument,
  type ArgValue,
  type DataSource,
  type FeedOrigin,
  type InsertCheck,
  type SelectionSet,
  type WrittenObject,
} from '../ir.ts';
import { printValue } from '../shared/print.ts';
import { argumentDefaults } from '../schema/schema-defaults.ts';
import type { SchemaModel } from '../schema/schema.ts';
import type { ReadOptions } from './mutation-options.ts';
import { alternatives, inlineSet, listItems, type ListOptionsHost, type OptimisticHost } from './optimistic.ts';
import type { Lazy } from '../checker/text-reads.ts';

/** A property of an object literal by name, the last one written. */
function propertyOf(host: OptimisticHost, node: Ast.Node, wanted: string): Ast.Node | undefined {
  const k = host.kind;
  let found: Ast.Node | undefined;
  for (const property of (node as Ast.ObjectLiteralExpression).properties) {
    if (property.kind === k.PropertyAssignment && host.nameOfProperty((property as Ast.PropertyAssignment).name) === wanted) {
      found = (property as Ast.PropertyAssignment).initializer;
    } else if (property.kind === k.ShorthandPropertyAssignment && host.nameOfProperty((property as Ast.ShorthandPropertyAssignment).name) === wanted) {
      found = (property as Ast.ShorthandPropertyAssignment).name;
    }
  }
  return found;
}

/** What a name rewritten as a value needs before it: in shorthand (`{ into, value }`), the property's name. */
const written = (host: OptimisticHost, node: Ast.Node): string =>
  (node.parent.kind === host.kind.ShorthandPropertyAssignment ? `${host.text(node)}: ` : '');

/** The list an option names (`into`, `from`), which is rewritten where it is written, by edits around it or (a const that holds the read) whole. */
function listNamed(host: ListOptionsHost, node: Ast.Node, wanted: 'into' | 'from'): Ast.Node | undefined {
  const list = propertyOf(host, node, wanted);
  const before = list && written(host, list);
  if (before) host.edit(host.start(list), host.start(list), before);
  return list;
}

/**
 * Reads `remove` and `insert` in the options of a mutation call: the types they name (for
 * their key fields, in `entities`), and the list `insert.into` names, which is rewritten
 * into what the runtime finds it by: the parent object (or the query root, or the feed),
 * the response key of the field with its arguments, and the type of its items.
 */
export function listOptions(
  host: ListOptionsHost,
  field: GraphQLField<unknown, unknown>,
  options: ReadOptions,
  entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>,
  /** A subscription's: each event's object goes into the list, or out of the lists (see `eventRemove`). */
  event?: true,
  /** A mutation's: what it selects of its field's result, where the object that takes an inserted value's place gets the fields the value writes. */
  result?: SelectionSet,
): { removed: string[]; fromFeed: string[]; feeds: Lazy<FeedOrigin>[] } {
  const where = `${field.name}()`;
  const removed: string[] = [];
  const fromFeed: string[] = [];
  const feeds: Lazy<FeedOrigin>[] = [];
  if (options.remove && event) eventRemove(host, options.remove, field, entities, removed, fromFeed, feeds);
  else if (options.remove) removeTypes(host, options.remove, where, entities, removed, fromFeed, feeds);
  if (options.insert) {
    const written = insertTarget(host, options.insert, where, entities, event && field.type);
    if (written && result && !event) selectInserted(host, field, result, written);
  }
  return { removed, fromFeed, feeds };
}

/** Why a field is selected on a mutation's result for an inserted value, as `tactiql print` says it. */
const INSERTED = 'selected for the inserted value';

/**
 * Selects on a mutation's result, on the object that takes an inserted value's place once the
 * mutation succeeds (as the runtime finds it: what the field returns, or the one field of a payload
 * that is of the value's type, not a list), the fields the value writes, as an optimistic value's
 * are: the server's values then replace the value's, also where the list is not asked again
 * (`refetch: false`, the end of a `{ previous }` feed). A field with arguments is not: no result
 * carries it, and the list is asked (TACTIQL1360).
 */
function selectInserted(host: OptimisticHost, field: GraphQLField<unknown, unknown>, result: SelectionSet, written: readonly WrittenObject[]): void {
  const returned = getNullableType(field.type);
  if (isListType(returned)) return;
  const named = getNamedType(returned).name;
  const fits = (type: string, object: string) => type === object || host.schema.possibleTypes(type).includes(object);
  for (const object of written) {
    // Query data as the value: the server's object already, which needs nothing of the result.
    if (object.whole) continue;
    let set: SelectionSet | undefined;
    if (fits(named, object.type)) set = result;
    else {
      const payload = host.schema.schema.getType(named);
      if (!isObjectType(payload)) continue;
      const children = Object.values(payload.getFields()).filter((child) => !child.args.length && !isListType(getNullableType(child.type)) && fits(getNamedType(child.type).name, object.type));
      if (children.length !== 1) continue;
      const child = children[0]!;
      let node = result.fields.get(child.name);
      if (!node) result.fields.set(child.name, (node = { key: child.name, name: child.name, args: [], set: createSelectionSet(getNamedType(child.type).name), cond: null, note: INSERTED }));
      set = node.set;
    }
    if (set) selectWritten(host, set, object);
  }
}

/** What `selectInserted` selects of one object the value writes, in `set` (its type's own fields, in an inline fragment where `set` is abstract). */
function selectWritten(host: OptimisticHost, set: SelectionSet, object: WrittenObject): void {
  // Key fields and __typename are selected on every keyed object anyway: no note on them.
  const leaf = (target: SelectionSet, name: string, note: string | undefined = INSERTED) => {
    if (!target.fields.has(name)) target.fields.set(name, { key: name, name, args: [], set: undefined, cond: null, note });
  };
  const abstract = isAbstractType(host.schema.schema.getType(set.type));
  if (abstract) leaf(set, '__typename', undefined);
  const target = set.type === object.type ? set : inlineSet(set, object.type);
  for (const key of host.keyFieldsOf(object.type)) leaf(target, key, undefined);
  for (const [name, nested] of object.fields) {
    const definition = host.schema.field(object.type, name);
    if (!definition || definition.args.length) continue;
    const type = getNamedType(definition.type);
    if (!isCompositeType(type)) {
      leaf(target, name);
      continue;
    }
    // An object or a list of them: what each literal in it writes; of query data (`author: viewer`), what finds it.
    const members = host.schema.possibleTypes(type.name).length ? host.schema.possibleTypes(type.name) : [type.name];
    const keyed = members.every((member) => host.keyFieldsOf(member).length);
    if (!nested.length && !keyed) continue;
    let node = target.fields.get(name);
    if (!node) target.fields.set(name, (node = { key: name, name, args: [], set: createSelectionSet(type.name), cond: null, note: INSERTED }));
    if (!node.set) continue;
    if (isAbstractType(type)) leaf(node.set, '__typename', undefined);
    if (keyed) for (const member of members) for (const key of host.keyFieldsOf(member)) leaf(member === type.name ? node.set : inlineSet(node.set, member), key, undefined);
    for (const each of nested) selectWritten(host, node.set, each);
  }
}

/**
 * Where each event of a subscription that returns `type` has its object of type `element`: the
 * event itself (''), or a field of its payload that is not a list (`reply` of `{ reply, thread }`),
 * the first one. Undefined where it has none.
 */
export function eventObjectField(schema: SchemaModel, type: GraphQLOutputType, element: string): string | undefined {
  if (isListType(getNullableType(type))) return undefined;
  const members = schema.possibleTypes(element);
  const fits = (name: string) => name === element || (schema.possibleTypes(name).length > 0 && schema.possibleTypes(name).every((member) => members.includes(member)));
  const named = getNamedType(type);
  if (fits(named.name)) return '';
  if (!isObjectType(named)) return undefined;
  return Object.values(named.getFields()).find((child) => !isListType(getNullableType(child.type)) && fits(getNamedType(child.type).name))?.name;
}

/** Why a type has no key, as a message says it: the config's `keys`, or the key fields it lacks. */
function noKey(host: OptimisticHost, type: string): string {
  return host.keyless?.(type) ? `the config says ${type} has none (keys: { ${type}: null })` : `${type} has no key fields (the keyFields config, \`id\` by default)`;
}

/** The types an event of `type` is or has (not in a list) that the config's `keys` gives no key. */
function keylessIn(host: OptimisticHost, type: GraphQLOutputType): string[] {
  if (isListType(getNullableType(type)) || !host.keyless) return [];
  const named = getNamedType(type);
  const names = [named.name, ...(isObjectType(named) ? Object.values(named.getFields()).filter((child) => !isListType(getNullableType(child.type))).map((child) => getNamedType(child.type).name) : [])];
  return [...new Set(names.flatMap((name) => host.schema.possibleTypes(name).length ? host.schema.possibleTypes(name) : [name]))].filter((name) => host.keyless!(name));
}

/** The keyed object types each event of a subscription that returns `type` is, or has in its payload (not in a list). */
function eventObjectTypes(host: OptimisticHost, type: GraphQLOutputType): string[] {
  if (isListType(getNullableType(type))) return [];
  const keyedAll = (name: string) => {
    const members = host.schema.possibleTypes(name);
    return members.length > 0 && members.every((member) => host.keyFieldsOf(member).length > 0) ? members : undefined;
  };
  const named = getNamedType(type);
  const own = keyedAll(named.name);
  if (own) return [...own];
  if (!isObjectType(named)) return [];
  for (const child of Object.values(named.getFields())) {
    if (isListType(getNullableType(child.type))) continue;
    const members = keyedAll(getNamedType(child.type).name);
    if (members) return [...members];
  }
  return [];
}

/**
 * `remove` of a subscription: `true` takes each event's object out of every list on screen,
 * `'Reply'` the Reply whose ID the event is, `{ from: feed }` the event's object out of that
 * feed only. The types it takes out, with their key fields.
 */
function eventRemove(host: ListOptionsHost, value: Ast.Node, field: GraphQLField<unknown, unknown>, entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>, removed: string[], fromFeed: string[], feeds: Lazy<FeedOrigin>[]): void {
  const k = host.kind;
  const node = host.skipOuter(value);
  const where = `${field.name}()`;
  const objects = eventObjectTypes(host, field.type);
  const returns = String(field.type);
  if (node.kind === k.TrueKeyword || (node.kind === k.ObjectLiteralExpression && propertyOf(host, node, 'from'))) {
    const from = node.kind === k.ObjectLiteralExpression ? listNamed(host, node, 'from') : undefined;
    if (!objects.length) {
      const keyless = keylessIn(host, field.type);
      host.report(codes.eventObject, value,
        `Each ${where} event is ${returns}, with no object with key fields in it (nor in a field of it that is not a list)` +
        `${keyless.length ? `: ${keyless.map((type) => noKey(host, type)).join(', ')}` : ''}, so ` +
        `remove: ${host.text(value)} has nothing to take out of the lists. Where each event is the ID of what was deleted, write the name of the type it is the ID of (remove: '<type>').`, 'event-remove');
      return;
    }
    if (from) {
      host.place(from);
      if (!host.isFeed(host.typeAt(host.skipOuter(from)))) {
        // A list read from query data: each event's object leaves that list only.
        const found = readList(host, from, where, 'remove', entities);
        if (!found) return;
        const types = objects.filter((type) => keyed(host, entities, type));
        if (found.check) host.removeCheck(Object.assign(found.check, { removes: types }));
        return;
      }
      const element = feedTarget(host, from, where, 'remove');
      if (!element) return;
      feeds.push(host.feedOrigin(from));
      for (const type of objects) if (keyed(host, entities, type) && !fromFeed.includes(type)) fromFeed.push(type);
      return;
    }
    for (const type of objects) if (keyed(host, entities, type) && !removed.includes(type)) removed.push(type);
    return;
  }
  const name = node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral ? (node as Ast.StringLiteral).text : undefined;
  if (name === undefined) {
    host.report(codes.eventObject, value,
      `remove of ${where} is true (each event's object leaves every list on screen), the type whose ID each event is ('Reply'), ` +
      `or { from: feed } (the event's object leaves that feed only), written in the call: not "${host.text(value)}".`, 'event-remove');
    return;
  }
  const keys = isObjectType(host.schema.schema.getType(name)) ? host.keyFieldsOf(name) : [];
  const key = keys.length === 1 ? host.schema.field(name, keys[0]!) : undefined;
  // The event is the ID: of the key field's type (an ID, or the Int a numeric key is).
  const isId = !!key && !isListType(getNullableType(field.type)) && getNamedType(field.type).name === getNamedType(key.type).name;
  if (!isId) {
    host.report(codes.eventObject, value,
      !key
        ? `remove: '${name}' takes each event of ${where} as the ID of the ${name} to remove: ${keys.length ? `${name} has ${keys.length} key fields (${keys.join(', ')}), not one` : host.keyless?.(name) ? noKey(host, name) : `${name} is not an object type with key fields`}. ` +
            (host.keyless?.(name) ? `Refetch the lists on each event (refetch: ['${name}']), or give ${name} key fields in keys.` : 'Return the removed object from the subscription and write remove: true.')
        : `remove: '${name}' takes each event as the ID of the ${name} to remove, ${/^[AEIOU]/.test(getNamedType(key.type).name) ? 'an' : 'a'} ${getNamedType(key.type).name} as its ${keys[0]} is, but each ${where} event is ${returns}. ` +
            (objects.length ? `Write remove: true to remove the ${objects.join(' or ')} the event is (or has).` : `Subscribe to a field that returns the ${name}'s ${keys[0]}.`), 'event-remove');
    return;
  }
  if (keyed(host, entities, name) && !removed.includes(name)) removed.push(name);
}

function keyed(host: OptimisticHost, entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>, type: string): boolean {
  const keys = host.keyFieldsOf(type);
  if (!keys.length) return false;
  entities[type] ??= { keys, fields: [] };
  return true;
}

/**
 * `remove: comment`, `remove: [a, b]`, `remove: { __typename: 'Comment', id }`: the types removed, with their key fields;
 * `remove: { from: feed, value }`: the types removed from that feed only, in `fromFeed`.
 */
function removeTypes(host: ListOptionsHost, value: Ast.Node, where: string, entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>, removed: string[], fromFeed: string[], feeds: Lazy<FeedOrigin>[]): void {
  const k = host.kind;
  const node = host.skipOuter(value);
  // `remove: { from: feed, value }`: the objects leave that feed only.
  const from = node.kind === k.ObjectLiteralExpression && !propertyOf(host, node, '__typename') ? listNamed(host, node, 'from') : undefined;
  if (from) {
    const objects = propertyOf(host, node, 'value');
    host.place(from);
    if (!host.isFeed(host.typeAt(host.skipOuter(from)))) {
      // A list read from query data (`issue.labels({ first: 10 })`, its `nodes` or `edges`): the objects leave that list only.
      const found = readList(host, from, where, 'remove', entities);
      if (!found) return;
      const types: string[] = [];
      if (objects) removeTypes(host, objects, where, entities, types, types, feeds);
      if (found.check) host.removeCheck(Object.assign(found.check, { removes: types }));
      return;
    }
    if (!feedTarget(host, from, where, 'remove')) return;
    // Which feed: its startPages() calls, once the project is linked (`tactiql print` asks that feed alone).
    feeds.push(host.feedOrigin(from));
    if (objects) removeTypes(host, objects, where, entities, fromFeed, fromFeed, feeds);
    return;
  }
  const items = node.kind === k.ArrayLiteralExpression ? [...(node as Ast.ArrayLiteralExpression).elements] : [value];
  for (const item of items) {
    const each = host.skipOuter(item.kind === k.SpreadElement ? (item as Ast.SpreadElement).expression : item);
    let types: readonly string[];
    if (each.kind === k.ObjectLiteralExpression) {
      const typename = propertyOf(host, each, '__typename');
      const given = typename && host.skipOuter(typename);
      const name = given && (given.kind === k.StringLiteral || given.kind === k.NoSubstitutionTemplateLiteral) ? (given as Ast.StringLiteral).text : undefined;
      types = name !== undefined && isObjectType(host.schema.schema.getType(name)) ? [name] : [];
      const missing = types.flatMap((type) => host.keyFieldsOf(type).filter((key) => !propertyOf(host, each, key)));
      if (types.length && missing.length) {
        host.report(codes.removeTarget, item,
          `The ${types[0]} removed by ${where} has no ${missing.join(', ')}: lists on screen find it by its key fields. Write ` +
          `{ __typename: '${types[0]}', ${missing.map((key) => `${key}: ...`).join(', ')} }, or pass the object read from query data.`, 'key');
        continue;
      }
    } else {
      types = host.carried(host.typeAt(each)).filter((type) => isObjectType(host.schema.schema.getType(type)));
      if (types.length) host.readsKeys(each);
    }
    if (!types.length) {
      // `{ id: todo.id }`: the key of query data at hand, whose object can be passed; `{ id }` alone names no type.
      const fromData = each.kind === k.ObjectLiteralExpression && (each as Ast.ObjectLiteralExpression).properties.some((property) => {
        const value = property.kind === k.PropertyAssignment ? host.skipOuter((property as Ast.PropertyAssignment).initializer) : undefined;
        return value?.kind === k.PropertyAccessExpression && host.carried(host.typeAt((value as Ast.PropertyAccessExpression).expression)).length > 0;
      });
      host.report(codes.removeTarget, item,
        `Cannot tell which object "${host.text(item)}" removed by ${where} is: pass an object read from query data, or write ` +
        "its type and key fields, { __typename: 'Comment', id: comment.id }.", fromData ? 'object' : 'typename-and-id');
      continue;
    }
    const keyless = types.filter((type) => !keyed(host, entities, type));
    for (const type of types) if (!keyless.includes(type) && !removed.includes(type)) removed.push(type);
    if (keyless.length) {
      host.report(codes.removeTarget, item,
        `${keyless.join(', ')} ${keyless.length > 1 ? 'have' : 'has'} no key fields (the keyFields config, \`id\` by default), so ` +
        `nothing finds ${keyless.length > 1 ? 'them' : 'it'} in the lists on screen: ${where} cannot remove it while it runs. Leave remove out; ` +
        'the lists refresh when the mutation returns.', 'keyless');
    }
  }
}

/** The connection type a list type is the `edges` of: `{ edges: [Edge] }` whose edges have a `node`. */
/** A connection: its `edges { node }` (the edge's typename too), or only its `nodes`; the type of the nodes. */
function connectionOf(host: OptimisticHost, type: string): { edge: string | undefined; node: string } | undefined {
  const object = host.schema.schema.getType(type);
  if (!isObjectType(object)) return undefined;
  const { edges, nodes } = object.getFields();
  if (edges && isListType(getNullableType(edges.type))) {
    const edge = getNamedType(edges.type);
    if (!isObjectType(edge)) return undefined;
    const node = edge.getFields().node;
    const named = node && getNamedType(node.type);
    return named && isCompositeType(named) && !isListType(getNullableType(node.type)) ? { edge: edge.name, node: named.name } : undefined;
  }
  const named = nodes && isListType(getNullableType(nodes.type)) ? getNamedType(nodes.type) : undefined;
  return named && isCompositeType(named) ? { edge: undefined, node: named.name } : undefined;
}

/**
 * The interface or union a page's list of objects of several types is of (a feed of `search`
 * results, `Todo | User`): the one whose members are those types, else the smallest that has
 * them all. Undefined where none has them, or two as small do.
 */
function abstractOf(host: OptimisticHost, types: readonly string[]): string | undefined {
  if (types.length < 2 || types.some((type) => !isObjectType(host.schema.schema.getType(type)))) return undefined;
  const candidates = Object.values(host.schema.schema.getTypeMap())
    .filter((type) => !type.name.startsWith('__') && host.schema.isAbstract(type.name))
    .map((type) => ({ name: type.name, members: host.schema.possibleTypes(type.name) }))
    .filter((candidate) => types.every((type) => candidate.members.includes(type)))
    .sort((a, b) => a.members.length - b.members.length);
  return candidates[0] && candidates[0].members.length !== candidates[1]?.members.length ? candidates[0].name : undefined;
}

const LIST_HELP =
  'Name the list where it is read from query data: a field of an object with key fields (into: todo.comments({ first: 20 })), ' +
  'of the query root (into: query.todos({ limit: 10 })), what startPages() returned (into: feed), or a list a definition ' +
  'returns, as startQuery(), api.live() or a member of what they return hand it out (into: timeline, where ' +
  'timeline = startQuery(timelineQuery, id); into: data.messages; into: current.data.value)';

/**
 * What `startPages()` returned, named by `insert.into` or `remove.from`: rewritten into what
 * the runtime finds its lists by (`{ feed, type, edge }`). The type of its items, or
 * undefined when it is reported.
 */
function feedTarget(host: ListOptionsHost, named: Ast.Node, where: string, option: 'insert' | 'remove'): string | undefined {
  const target = host.skipOuter(named);
  const json = JSON.stringify;
  const verb = option === 'insert' ? 'insert into' : 'remove from';
  const code = option === 'insert' ? codes.insertTarget : codes.removeTarget;
  if (!host.isFeed(host.typeAt(target))) {
    host.report(code, named,
      `"${host.text(named)}" is not what startPages() returned, so ${where} cannot ${verb} it: remove: { from: feed, value } names a feed; ` +
        'to hide the object from every list, write remove: value.', option === 'insert' ? 'derived' : 'feed');
    return undefined;
  }
  const carried = host.carried(host.typeAt(target)).filter((type) => host.schema.schema.getType(type));
  const connection = carried.length === 1 ? connectionOf(host, carried[0]!) : undefined;
  const element = connection?.node ?? (carried.length === 1 ? carried[0] : abstractOf(host, carried));
  if (!element) {
    host.report(code, named,
      `The pages of "${host.text(named)}" are not one list of objects of one type, so ${where} cannot ${verb} them. ${LIST_HELP}.`, option === 'insert' ? 'derived' : 'feed');
    return undefined;
  }
  host.notRead(target);
  host.edit(host.start(target), host.start(target), '{ feed: ');
  host.edit(target.end, target.end, `, type: ${json(element)}${connection?.edge ? `, edge: ${json(connection.edge)}` : ''} }`);
  return element;
}

function insertTarget(host: ListOptionsHost, insert: Ast.Node, where: string, entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>, event?: GraphQLOutputType): WrittenObject[] | undefined {
  const k = host.kind;
  const node = host.skipOuter(insert);
  if (node.kind !== k.ObjectLiteralExpression) {
    host.report(codes.insertTarget, insert,
      `Write the insert option of ${where} as an object literal in the call, { into: todo.comments({ first: 20 }), value: { ... } }, ` +
      `not "${host.text(insert)}": the compiler resolves the list it names when it compiles the call.`, 'literal');
    return;
  }
  const into = listNamed(host, node, 'into');
  const value = event ? undefined : propertyOf(host, node, 'value');
  if (!into) return; // the type checker says it is missing
  // What the value gives the list is checked here (TACTIQL1129), whatever its option's type says (`object` for a list of objects with no key).
  if (value) host.place(value);
  /** For a subscription: where each event has the list's object, or undefined where it has none (reported). */
  const eventOf = (element: string): InsertCheck['event'] | undefined => {
    if (!event) return undefined;
    const field = eventObjectField(host.schema, event, element);
    if (field === undefined) {
      host.report(codes.eventObject, into,
        `Each ${where} event is ${String(event)}, with no ${element} in it (nor in a field of it that is not a list) to go into ` +
        `"${host.text(into)}", a list of ${element}. Insert into a list of what the event is, or subscribe to a field that returns a ${element}.`, 'event-type');
      return undefined;
    }
    // The row is told from the list's rows (the poster's own, a refetch's) by its key: a type without one cannot go in.
    const members = host.schema.possibleTypes(element).length ? host.schema.possibleTypes(element) : [element];
    const keyless = members.filter((member) => !host.keyFieldsOf(member).length);
    if (keyless.length) {
      host.report(codes.eventObject, into,
        `Each ${where} event goes into "${host.text(into)}" as its own row, told from the rows the list has by its key, and ` +
        `${keyless.map((type) => noKey(host, type)).join(', ')}: an event the list already has (the row a mutation posted, a refetch's) would show twice. ` +
        `Leave insert out and refetch the list on each event (refetch: ['${element}']), or give ${keyless.join(' and ')} key fields.`, 'event-key');
      return undefined;
    }
    keyed(host, entities, element);
    for (const member of host.schema.possibleTypes(element)) keyed(host, entities, member);
    return { field: field || undefined };
  };
  // `at` as the runtime reads it: 'start' where it is left out; undefined where it is not a literal.
  const atNode = propertyOf(host, node, 'at');
  const atValue = atNode && host.skipOuter(atNode);
  const place = !atNode ? 'start' as const
    : atValue && (atValue.kind === k.StringLiteral || atValue.kind === k.NoSubstitutionTemplateLiteral) && ['start', 'end'].includes((atValue as Ast.StringLiteral).text)
      ? (atValue as Ast.StringLiteral).text as 'start' | 'end'
      : undefined;
  host.place(into);
  const target = host.skipOuter(into);
  let element: string | undefined;

  let check: { -readonly [K in keyof InsertCheck]: InsertCheck[K] } | undefined;
  if (host.isFeed(host.typeAt(target))) {
    // A feed: the runtime finds the list in its first or last page.
    element = feedTarget(host, into, where, 'insert');
    if (!element) return;
    if (host.isPreviousFeed(host.typeAt(target)) && !propertyOf(host, node, 'at')) {
      // Its start is the oldest item loaded, its end the newest: no default fits both a message sent and one found.
      host.report(codes.insertAt, into,
        `"${host.text(into)}" is a feed read from its end ({ previous }), so the insert of ${where} names the end it goes to: ` +
        `at: 'end' for a new item (a message sent shows at once, after the newest, and asks the feed nothing again), or ` +
        `at: 'start' for one before the oldest (it shows once hasPrevious is false).`, 'name-end');
      return;
    }
    const source = into.getSourceFile();
    const each = event && eventOf(element);
    if (event && !each) return;
    check = {
      where, into: host.text(into), field: '', type: element, parents: [], feed: host.feedOrigin(target), at: { start: into.getStart(source), end: into.end }, place,
      ...(host.isPreviousFeed(host.typeAt(target)) ? { previous: true as const } : {}), values: [], ...(each ? { event: each } : {}),
    };
  } else {
    // A list read from query data: the value is checked against it, and a subscription's events selected for it.
    const found = readList(host, into, where, 'insert', entities, (element) => {
      const each = event && eventOf(element);
      if (event && !each) return false;
      return { place, ...(each ? { event: each } : {}) };
    });
    if (!found) return;
    element = found.element;
    check = found.check;
    if (!check) {
      // Arguments the compiler cannot pair with the query's (reported): the value is checked all the same.
      return value ? insertValue(host, value, element, where, entities) : undefined;
    }
  }

  // A subscription's: its events are the values, whose reads are merged into what it selects once the project is linked.
  if (event && check) host.insertCheck(check);
  if (!value) return;
  const written = insertValue(host, value, element, where, entities);
  // `edge`: the fields of the edge's own, as an object literal; its node is the value and its cursor the neighbour's.
  const edgeNode = propertyOf(host, node, 'edge');
  let edge: InsertCheck['edge'];
  if (edgeNode) {
    const literal = host.skipOuter(edgeNode);
    const fields: string[] = [];
    let ok = literal.kind === k.ObjectLiteralExpression;
    for (const property of ok ? (literal as Ast.ObjectLiteralExpression).properties : []) {
      const field = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
        ? host.nameOfProperty((property as Ast.PropertyAssignment).name) : undefined;
      if (field === undefined) ok = false;
      else fields.push(field);
    }
    const own = fields.filter((field) => field === 'node' || field === 'cursor');
    if (!ok) {
      host.report(codes.insertValue, edgeNode,
        `Write insert.edge of ${where} as an object literal of the edge's fields, like { starredAt: new Date().toISOString() }, not "${host.text(edgeNode)}": ` +
        'the compiler checks it has every field the list\'s edges are read with.', 'literal');
      return;
    }
    if (own.length) {
      host.report(codes.insertValue, edgeNode,
        `insert.edge of ${where} gives ${own.map((field) => `"${field}"`).join(' and ')}, which the edge has already: its node is the value, and its cursor ` +
        'is its neighbour\'s until the server answers. Leave them out of edge: it gives the fields of the edge\'s own (starredAt).', 'edge');
      return;
    }
    edge = { fields, text: host.text(edgeNode) };
  }
  // Query data in every arm: the server's object already, which no result has to replace (see `InsertCheck.existing`).
  const existing = !!written?.length && written.every((each) => each.whole);
  if (existing) host.edit(value.end, value.end, ', existing: true');
  // Reported where it is wrong: what it writes is checked against the list only once it is right.
  if (written && check) host.insertCheck(Object.assign(check, { values: written }, existing ? { existing: true as const } : {}, edge ? { edge } : {}));
  return written;
}

/** What `readList` found: the type of the list's items, and the list to check the value against (none where it is reported). */
interface ReadList {
  readonly element: string;
  readonly check?: { -readonly [K in keyof InsertCheck]: InsertCheck[K] } | undefined;
}

/**
 * A list read from query data, named by `insert.into` or `remove.from`: a field of an object
 * with key fields or of the query root, with its arguments (a connection, or the connection's
 * `nodes` or `edges`, is found by the field that is the connection: its own types have no key,
 * and need none), or a list a definition returns, as it was handed out. Rewritten into what
 * the runtime finds the list by (`{ parent, key, type, edge }`, `{ list, type, edge }`).
 * `admit`: what the caller adds to the check once the type of the items is known (false:
 * reported there, nothing is rewritten). Undefined where it is reported.
 */
function readList(
  host: ListOptionsHost,
  into: Ast.Node,
  where: string,
  option: 'insert' | 'remove',
  entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>,
  admit: (element: string) => Partial<InsertCheck> | false = () => ({}),
): ReadList | undefined {
  const k = host.kind;
  const json = JSON.stringify;
  const code = option === 'insert' ? codes.insertTarget : codes.removeTarget;
  const verb = option === 'insert' ? 'insert into' : 'remove from';
  const named = option === 'insert' ? 'insert.into' : 'remove.from';
  // `remove: { from }` has its recipes: a list the compiler cannot find, or no list, hides the object from every list instead.
  // (Both codes have `keyless`; the other recipes are each code's own, which the type of `code` cannot tell apart.)
  const recipe = (insert: 'derived' | 'field' | 'keyless') => (option === 'insert' ? insert : insert === 'keyless' ? 'keyless' : 'feed') as 'keyless';
  /** Where the list read ends: `.nodes` or `.edges` after the connection is rewritten with it. */
  const outer = host.skipOuter(into);
  let target = outer;
  const accessOf = (node: Ast.Node) => {
    let access: Ast.PropertyAccessExpression | undefined;
    let call: Ast.CallExpression | undefined;
    if (node.kind === k.CallExpression) {
      call = node as Ast.CallExpression;
      const callee = host.skipOuter(call.expression);
      if (callee.kind === k.PropertyAccessExpression) access = callee as Ast.PropertyAccessExpression;
    } else if (node.kind === k.PropertyAccessExpression) {
      access = node as Ast.PropertyAccessExpression;
    }
    const receiver = access?.expression;
    const name = access && host.nameOfProperty(access.name);
    const parents = receiver ? host.direct(host.typeAt(receiver)) : [];
    const definition = name === undefined ? undefined : parents.length ? host.schema.field(parents[0]!, name) : undefined;
    return { access, call, receiver, name, parents, definition };
  };
  let read = accessOf(target);
  /** A field of the schema read on its receiver, as the list has to be. */
  const isField = (each: ReturnType<typeof accessOf>) =>
    !!each.access && !!each.receiver && each.name !== undefined && !!each.definition && each.parents.every((parent) => !!host.schema.field(parent, each.name!));
  // A connection's `nodes` or `edges` (GitHub's `issue.labels({ first: 10 })?.nodes`): the list is the connection's field.
  const connectionField = (outerRead: ReturnType<typeof accessOf>, at: Ast.Node, own: boolean) => {
    if (!(outerRead.receiver && (outerRead.name === 'nodes' || outerRead.name === 'edges') && outerRead.parents.length === 1 && connectionOf(host, outerRead.parents[0]!))) return undefined;
    const inner = host.skipOuter(outerRead.receiver);
    const field = accessOf(inner);
    const type = field.definition && getNamedType(field.definition.type);
    if (!(field.definition && type?.name === outerRead.parents[0] && !isListType(getNullableType(field.definition.type)))) return undefined;
    if (own) host.notRead(at);
    return { inner, field };
  };
  // A const that holds the read (`const labels = issue.labels({ first: 10 })?.nodes ?? []`, `const { nodes } = issue.labels(...) ?? {}`):
  // its read stands for it, and the name is rewritten whole, the declaration a read like any other.
  const local = read.access ? undefined : host.listLocal(outer);
  if (local && 'refused' in local) {
    host.report(code, into, `"${host.text(into)}" is not a list the compiler can follow, so ${where} cannot ${verb} it: ${local.refused}`, recipe('derived'));
    return undefined;
  }
  let held: { declaration: string; read: string } | undefined;
  if (local) {
    let candidate = accessOf(local.read);
    let at: Ast.Node = local.read;
    if (local.member === undefined) {
      const redirected = connectionField(candidate, at, false);
      if (redirected) ({ inner: at, field: candidate } = redirected);
    } else {
      // A member of the connection it holds: its nodes or edges, nothing else.
      const type = candidate.definition && getNamedType(candidate.definition.type);
      const connected = type && !isListType(getNullableType(candidate.definition!.type)) && connectionOf(host, type.name);
      if (!connected || (local.member !== 'nodes' && local.member !== 'edges')) candidate = accessOf(outer);
    }
    if (isField(candidate)) {
      target = at;
      read = candidate;
      held = { declaration: local.declaration, read: host.text(local.read) };
    }
  }
  if (!held) {
    const redirected = connectionField(read, target, true);
    if (redirected) {
      target = redirected.inner;
      read = redirected.field;
    }
  }
  const { access, call, receiver, name, parents, definition } = read;
  if (!isField(read) || !access || !receiver || name === undefined || !definition) {
    // A list a definition returns, as it was handed out: the runtime finds where it shows.
    const lists = host.definitionLists(target);
    if (!lists) {
      host.report(code, into,
        `"${host.text(into)}" is not a list the compiler can find on screen, so ${where} cannot ${verb} it: it is not read ` +
        `from query data where it is named, and no definition returns it as it is (a list made in the code, like ` +
        `feed.pages.flatMap(...), a filtered or sorted copy, or a fallback such as ?? [] written here, is in no query). ` +
        (option === 'insert' ? `${LIST_HELP}.` : 'Name the list where it is read from query data (from: issue.labels({ first: 10 })), what startPages() returned (from: feed), or hide the object from every list: remove: value.'),
        recipe('derived'));
      return undefined;
    }
    const carried = host.carried(host.typeAt(target)).filter((type) => host.schema.schema.getType(type));
    const connection = carried.length === 1 ? connectionOf(host, carried[0]!) : undefined;
    const element = connection?.node ?? (carried.length === 1 && isCompositeType(host.schema.schema.getType(carried[0]!)) ? carried[0] : undefined);
    if (!element) {
      host.report(code, into,
        `"${host.text(into)}" is not one list of objects of one type (it holds ${carried.join(' | ') || 'no schema type'}), so ${where} cannot ${verb} it. ${LIST_HELP}.`, recipe('derived'));
      return undefined;
    }
    const added = admit(element);
    if (!added) return undefined;
    host.edit(host.start(target), host.start(target), '{ list: ');
    host.edit(target.end, target.end, `, type: ${json(element)}${connection?.edge ? `, edge: ${json(connection.edge)}` : ''} }`);
    return { element, check: { where, into: host.text(into), field: '', type: element, parents: [], definition: lists, values: [], ...added } };
  }
  const type = getNamedType(definition.type);
  const list = isListType(getNullableType(definition.type));
  const connection = !list ? connectionOf(host, type.name) : undefined;
  const element = list && isCompositeType(type) ? type.name : connection?.node;
  const root = parents.length === 1 && parents[0] === host.schema.queryType;
  const keyless = root ? [] : parents.filter((parent) => !keyed(host, entities, parent));
  if (!element || keyless.length) {
    host.report(code, into,
      !element
        ? `"${name}" of ${parents.join(' | ')} is ${String(definition.type)}, not a list of objects or a connection, so ${where} cannot ${verb} it. ${LIST_HELP}.`
        : `The list "${host.text(into)}" belongs to ${keyless.length > 1 ? 'objects' : `${/^[AEIOU]/.test(keyless[0]!) ? 'an' : 'a'} ${keyless[0]}`}, and ${keyless.map((each) => noKey(host, each)).join('; ')}: ` +
          `the lists of "${name}" on screen cannot be told apart from those of other ${keyless.join(', ')} objects, so ${where} cannot ${verb} it. ` +
          (option === 'insert' ? 'Leave insert out: the list refreshes when the mutation returns.' : 'Hide the object from every list instead (remove: value), or leave remove out: the list refreshes when the mutation returns.'),
      !element ? recipe('field') : recipe('keyless'));
    return undefined;
  }
  const added = admit(element);
  if (!added) return undefined;
  const check: NonNullable<ReadList['check']> = {
    where, into: host.text(into), field: name, type: element, parents: root ? [host.schema.queryType!] : parents, at: { start: into.getStart(into.getSourceFile()), end: into.end }, values: [], ...added,
    held: host.dataSources(receiver),
  };
  // The arguments as the read prints them, so the response key is the one the queries use.
  const args: Argument[] = [];
  let constant = true;
  const literal = call?.arguments[0] && host.skipOuter(call.arguments[0]);
  if (literal && !(literal.kind === k.Identifier && (literal as Ast.Identifier).text === 'undefined')) {
    if (literal.kind !== k.ObjectLiteralExpression) constant = false;
    else {
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const argName = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
          ? host.nameOfProperty((property as Ast.PropertyAssignment).name) : undefined;
        const argValue = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        const argument = argName === undefined ? undefined : definition.args.find((arg) => arg.name === argName);
        if (argName !== undefined && !argument) continue; // the type checker reports unknown arguments
        const value = argument && argValue ? host.constantArgument(argValue, argument.type) : undefined;
        if (argName === 'first') check.first = value?.kind === 'constant' && /^\d+$/.test(value.text) ? Number(value.text) : true;
        if (!value) constant = false;
        else args.push({ name: argName!, value });
      }
    }
  }
  // The schema's defaults of the arguments: a read that leaves one out reads the same list as one that writes it.
  const defaults = definition.args.length ? argumentDefaults(definition.args) : undefined;
  const emit = (key: string, paths?: readonly string[], argumentPaths?: readonly string[], values?: unknown) => {
    check.key = key;
    // The runtime finds the list by its field's name (in the key) and argument values: `args`, the code's (or the literals'
    // values), with the `defaults`, compared with each mounted query's.
    const fields = `, key: ${json(key)}, type: ${json(element)}${connection?.edge ? `, edge: ${json(connection.edge)}` : ''}` +
      `${defaults ? `, defaults: ${json(defaults)}` : ''}${values !== undefined ? `, args: ${json(values)}` : ''}`;
    const argument = (paths || argumentPaths) && call?.arguments[0];
    // The runtime reads the values of the variables at `paths` from the argument, or for a
    // list a fragment reads, the values at `fields`, which it compares with the field's
    // arguments in each query's document.
    const where = paths ? `, paths: ${json(paths)}` : `, fields: ${json(argumentPaths)}`;
    // A const that holds the read: the name, whole, by the holder it was read on (a name, checked below).
    if (held) host.edit(host.start(outer), outer.end, `${written(host, outer)}{ parent: ${root ? 'null' : host.text(receiver)}${fields} }`);
    // Through the end of the read: `?.nodes` after the connection goes with it.
    else if (root) {
      if (!argument) host.edit(host.start(target), outer.end, `{ parent: null${fields} }`);
      else {
        // The argument stays where it is, with what is compiled inside it.
        host.edit(host.start(target), host.start(argument), `{ parent: null${fields}${where}, args: `);
        host.edit(argument.end, outer.end, ' }');
      }
    } else {
      host.edit(host.start(target), host.start(target), '{ parent: ');
      if (!argument) host.edit(receiver.end, outer.end, `${fields} }`);
      else {
        host.edit(receiver.end, host.start(argument), `${fields}${where}, args: `);
        host.edit(argument.end, outer.end, ' }');
      }
    }
  };
  if (held) {
    // The holder is named again where the call is, and the arguments are what the key says: a name, and literals or constants.
    const holder = root ? undefined : host.skipOuter(receiver);
    const why = !constant ? `the arguments of "${name}" there are not literals or constants`
      : holder && holder.kind !== k.Identifier ? `"${host.text(receiver)}", the object "${name}" is read on there, is no name the call can use again`
      : undefined;
    if (why) {
      host.report(code, into,
        `"${host.text(into)}" holds ${held.read} (${held.declaration}), but ${why}, so ${where} cannot ${verb} it. ` +
        `Write the read at the option itself (${named.split('.')[1]}: ${held.read}).`, recipe('derived'));
      return { element };
    }
  } else host.notRead(target);
  if (!root) host.readsKeys(receiver);
  if (constant) {
    const sortKey = (arg: Argument) => `(${arg.name}: ${printValue(arg.value)})`;
    args.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
    if (!held) host.notRead(access);
    emit(host.responseKey(name, args), undefined, undefined, args.length ? Object.fromEntries(args.map((arg) => [arg.name, plain(arg.value)])) : undefined);
    return { element, check };
  }
  const called = literal && host.firstCall(literal);
  if (called) {
    // Calls are not moved to where the query starts, so the list's query cannot have this value.
    host.notRead(access);
    host.report(codes.insertArguments, called,
      `The arguments of "${name}" in ${named} call ${host.text((called as Ast.CallExpression).expression ?? called)}(), so they ` +
      `cannot be the values a query on screen read the list with: write them as in the read that shows the list ` +
      `(${name}({ limit }) where the list is ${name}({ limit })), or as literals or constants.`, 'call');
    return { element };
  }
  // Arguments known when the code runs (`{ limit }`, a prop): read like the query reads
  // them, with the same variables, so the response key is the one its list has.
  host.keyOfRead(access, (key, paths, argumentPaths) => {
    if (key !== undefined) emit(key, paths, argumentPaths);
    else {
      host.report(codes.insertArguments, call!.arguments[0] ?? into,
        `The arguments of "${name}" in ${named} could not be read like a query reads them: write them as in the read that ` +
        `shows the list (${name}({ limit }) where the list is ${name}({ limit })), or as literals or constants.`, 'call');
    }
  });
  return { element, check };
}

/** A constant argument's value, as JSON carries it (an enum as its name). */
function plain(value: ArgValue): unknown {
  if (value.kind === 'constant') return valueFromASTUntyped(parseValue(value.text));
  if (value.kind === 'list') return value.items.map(plain);
  if (value.kind === 'object') return Object.fromEntries(value.fields.map((field) => [field.name, plain(field.value)]));
  return undefined;
}

/**
 * The object `insert` shows: written in the call, with the key fields of its type (a new
 * one gets `temporaryId()`), and fields of that type without arguments. Nested objects may
 * be literals too, or query data (`author: viewer`); a list of objects is `[]`, a list of
 * literals or `xs.map((x) => ({ ... }))`, each item checked like the value. Returns what it
 * writes, for the check against what the list's items read, or undefined where it is reported.
 * Written as a condition (`c ? { ... } : { ... }`, `c ? { ... } : null`, `c && { ... }`),
 * each arm is one such object, checked alone; an arm that is nothing inserts nothing, which
 * an item of a list cannot be (`item`).
 */
function insertValue(
  host: ListOptionsHost,
  value: Ast.Node,
  type: string,
  where: string,
  entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>,
  nested?: string,
  item?: boolean,
): WrittenObject[] | undefined {
  const arms = alternatives(host, value);
  if (arms.empty && item) {
    host.report(codes.insertValue, value,
      `An item of a list in the value ${where} inserts cannot be nothing ("${host.text(value)}" may be null, undefined or false): ` +
      'the list would hold it. Write the items it has, like xs.filter((x) => x.ready).map((x) => ({ ... })).', 'item');
    return undefined;
  }
  const out: WrittenObject[] = [];
  let ok = true;
  for (const arm of arms.nodes) {
    const written = insertObject(host, arm, type, where, entities, nested);
    if (written) out.push(written);
    else ok = false;
  }
  return ok ? out : undefined;
}

function insertObject(
  host: ListOptionsHost,
  value: Ast.Node,
  type: string,
  where: string,
  entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>,
  nested?: string,
): WrittenObject | undefined {
  const k = host.kind;
  const node = host.skipOuter(value);
  const what = nested ? `the ${nested} in the value ${where} inserts` : `the value ${where} inserts`;
  const What = what[0]!.toUpperCase() + what.slice(1);
  if (node.kind !== k.ObjectLiteralExpression) {
    // Query data of the row's type (an existing label, read from the repository's labels): what its own query selects
    // of it has to cover what the list's items read, checked once the project is linked.
    const types = nested ? [] : host.carried(host.typeAt(node)).filter((each) => isObjectType(host.schema.schema.getType(each)));
    const data = types.length === 1 && host.schema.possibleTypes(type).includes(types[0]!) ? types[0] : undefined;
    if (data === undefined) {
      host.report(codes.insertValue, value,
        `Write ${what} as an object literal, like { id: temporaryId(), text }, ${nested ? '' : `or pass query data of a ${type} (an object read from a query), `}` +
        `not "${host.text(value)}": the compiler checks it has the fields the list's items read.`, 'literal');
      return undefined;
    }
    const keys = host.keyFieldsOf(data);
    if (!keys.length) {
      host.report(codes.insertValue, node,
        `${What} is a ${data}, and ${noKey(host, data)}: nothing tells it from the ${data} the server returns, so the list cannot ` +
        'show it while the mutation runs. Leave insert out: the list refreshes when the mutation returns.', 'keyless');
      return undefined;
    }
    entities[data] ??= { keys, fields: [] };
    host.readsKeys(node);
    return { type: data, start: host.start(node), end: node.end, fields: new Map(), whole: { text: host.text(node), sources: host.dataSources(node) } };
  }
  const written = new Map<string, { property: Ast.Node; value: Ast.Node }>();
  for (const property of (node as Ast.ObjectLiteralExpression).properties) {
    const name = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
      ? host.nameOfProperty((property as Ast.PropertyAssignment).name) : undefined;
    if (name === undefined) {
      host.report(codes.insertValue, property,
        `Write each field of ${what} as "name: value"${property.kind === k.SpreadAssignment ? ' instead of spreading' : ''}: the ` +
        'compiler checks each field against the type of the list\'s items.', 'spread');
      return undefined;
    }
    written.set(name, { property, value: property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name });
  }
  let concrete = type;
  const typename = written.get('__typename');
  const given = typename && host.skipOuter(typename.value);
  if (given && (given.kind === k.StringLiteral || given.kind === k.NoSubstitutionTemplateLiteral)) concrete = (given as Ast.StringLiteral).text;
  if (!host.schema.possibleTypes(type).includes(concrete) || host.schema.isAbstract(concrete)) {
    host.report(codes.insertValue, typename?.value ?? node,
      `${What} is a ${type}, which can be ${host.schema.possibleTypes(type).join(' or ')}: write which one it is, ` +
      `{ __typename: '${host.schema.possibleTypes(type)[0] ?? type}', ... }.`, 'type');
    return undefined;
  }
  // A nested object's type is the field's, which only the compiler knows: the runtime builds
  // the item from what is written, so it is written in (the list's item type the runtime has).
  if (nested && !typename) host.edit(host.start(node) + 1, host.start(node) + 1, ` __typename: ${JSON.stringify(concrete)},`);
  const keys = host.keyFieldsOf(concrete);
  if (!nested && !keys.length) {
    // The runtime tells the object it shows from the one the server returns (and from the list's own) by its key.
    host.report(codes.insertValue, node,
      `${What} is a ${concrete}, and ${noKey(host, concrete)}: nothing tells it from the ` +
      `${concrete} the server returns, so the list cannot show it while the mutation runs. Leave insert out: the list refreshes ` +
      'when the mutation returns.', 'keyless');
    return undefined;
  }
  if (keys.length) entities[concrete] ??= { keys, fields: [] };
  const missing = keys.filter((key) => !written.has(key));
  let ok = true;
  if (missing.length) {
    ok = false;
    host.report(codes.insertValue, node,
      `${What} has no ${missing.join(', ')}: write ${missing.map((key) => `${key}: temporaryId()`).join(', ')} for an object the ` +
      'server has not made yet (temporaryId() from the runtime makes one that cannot collide).', 'key');
  }
  const fields = new Map<string, readonly WrittenObject[]>();
  const data = new Map<string, { text: string; sources: Lazy<readonly DataSource[]> }[]>();
  for (const [name, entry] of written) {
    if (name === '__typename') continue;
    const definition = host.schema.field(concrete, name);
    if (!definition) {
      ok = false;
      host.report(codes.insertValue, entry.property, `${concrete} has no field "${name}"${host.schema.nearestField([concrete], name)}, so ${what} cannot have one.`, 'field');
      continue;
    }
    // A field with arguments (`avatar(size)`, `comments(first)`) is written once: a new object's
    // value for every set of arguments, which the runtime gives each read of it in the list.
    const named = getNamedType(definition.type);
    if (!isCompositeType(named)) {
      fields.set(name, []);
      continue;
    }
    // Each arm of a condition alone (`c ? { ... } : null`, `c ? xs.map(...) : []`); null is none.
    const list = isListType(getNullableType(definition.type));
    const out: WrittenObject[] = [];
    for (const arm of alternatives(host, entry.value).nodes) {
      const given = host.skipOuter(arm);
      if (list) {
        const items = listItems(host, arm);
        if (!items) {
          ok = false;
          host.report(codes.insertValue, arm,
            `Write "${name}" of ${what} as a list the compiler can see the items of: [] for none yet, a list of object literals ` +
            `([{ ${host.keyFieldsOf(named.name).length && !host.schema.isAbstract(named.name) ? `${host.keyFieldsOf(named.name)[0]}: temporaryId(), ` : ''}... }]) ` +
            `or ${host.text(arm).length < 40 ? host.text(arm) : 'items'}.map((item) => ({ ... })), not "${host.text(arm)}": ` +
            `each ${named.name} is checked like the value, against what the list's items read of it.`, 'list');
          continue;
        }
        for (const item of items) {
          const each = insertValue(host, item, named.name, where, entities, `${named.name} in ${name}`, true);
          if (each) out.push(...each);
          else ok = false;
        }
        continue;
      }
      if (given.kind === k.ObjectLiteralExpression) {
        const each = insertObject(host, arm, named.name, where, entities, name);
        if (each) out.push(each);
        else ok = false;
        continue;
      }
      // Query data, like the viewer: it has to have what the list's items read of it.
      host.readsKeys(given);
      data.set(name, [...data.get(name) ?? [], { text: host.text(arm), sources: host.dataSources(given) }]);
    }
    fields.set(name, out);
  }
  return ok ? { type: concrete, start: host.start(node), end: node.end, fields, ...(data.size ? { data } : {}) } : undefined;
}
