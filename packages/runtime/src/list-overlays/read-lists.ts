/**
 * Lists read from query data (see `ListAt`): the response keys of an object that show one, the
 * arguments it was read with, where a list a definition handed out shows, and the lists a key's data has.
 */
import { ALIAS, entityOf, type FieldNode, fieldsNamed, type Inserted, isObject, keyOf, type ListAt, memos, type Scoped, type Store, type ValueNode, valueOf } from '../optimistic.ts';
import { type Asked, pathTo, type Place } from '../views.ts';
import { gql, stringifyVariables } from '@urql/core';
import { artifactOf, type OperationArtifact } from '../index.ts';
import { unguarded } from '../guard.ts';
import { feedTargetOf, mirrorPage, refetchedPageOf } from './feeds.ts';

/** Whether a query's variables are those the insert's list was read with (by name, or where a fragment reads it, by the field's arguments). */
function sameVariables(inserted: ListAt, asked: Asked | undefined): boolean {
  const variables = asked?.variables;
  if (inserted.argumentValues) {
    const fields = asked?.document && fieldsNamed(asked.document).get(inserted.key!);
    if (!fields) return true;
    return fields.some((field) => Object.entries(inserted.argumentValues!).every(([path, value]) => stringifyVariables(argumentAt(field, path, variables)) === value));
  }
  if (!inserted.variables || !variables) return true;
  return Object.entries(inserted.variables).every(([name, value]) => stringifyVariables(variables[name]) === value);
}

/**
 * The response keys of an object that show a list (see `ListAt.values`): the fields of its name the query's document
 * reads with the same argument values, whatever their aliases. Where the list has no values, or the query no document,
 * its response key with the same variables, as the code wrote it.
 */
export function namesOf(list: ListAt, object: Record<string, unknown>, asked: Asked | undefined): string[] {
  const fields = list.values !== undefined && list.field !== undefined && asked?.document ? fieldsOf(asked.document) : undefined;
  if (!fields?.size) return list.key !== undefined && list.key in object && sameVariables(list, asked) ? [list.key] : [];
  // A key that is not the compiler's alias (`todos_filter: todos(…)`, written by hand) names its field by the node it has here.
  const named = list.key !== undefined && list.field === list.key ? fields.get(list.key)?.[0]?.name.value : undefined;
  const field = named ?? list.field;
  const out: string[] = [];
  for (const name of Object.keys(object)) {
    if (fields.get(name)?.some((node) => node.name.value === field && valuesOf(node, asked!.variables, list.defaults) === list.values)) out.push(name);
  }
  return out;
}

/** The values a field of a document has for its arguments with the query's variables, as one string (see `ListAt.values`). */
export function valuesOf(field: FieldNode, variables: Readonly<Record<string, unknown>> | undefined, defaults: ListAt['defaults']): string {
  const args: Record<string, unknown> = {};
  for (const argument of field.arguments ?? []) args[argument.name.value] = valueOf(argument.value, variables);
  return argumentsKey(args, defaults);
}

const stripped = new WeakMap<object, Map<string, FieldNode[]>>();

/**
 * A query's fields by response key: from its document, or for one compiled without it (`persisted.stripDocuments`), from
 * the fields with arguments the compiler wrote beside it (`OperationArtifact.fields`).
 */
export function fieldsOf(document: Asked['document'] & object): Map<string, FieldNode[]> {
  const found = fieldsNamed(document);
  if (found.size) return found;
  let fields = stripped.get(document);
  if (!fields) {
    const text = artifactOf(document)?.fields;
    stripped.set(document, (fields = text ? fieldsNamed(gql(`{ ${text} }`)) : found));
  }
  return fields;
}

/** Argument values as one string: as urql writes variables (keys sorted, undefined left out), with the defaults where one is absent. */
function argumentsKey(args: unknown, defaults: ListAt['defaults']): string {
  let out: unknown = isObject(args) ? args : {};
  // Shorter paths first: a default object of an argument, then the defaults of its fields.
  for (const path of Object.keys(defaults ?? {}).sort((a, b) => a.split('.').length - b.split('.').length)) out = filled(out, path.split('.'), defaults![path]);
  return stringifyVariables(out);
}

const filled = (value: unknown, steps: readonly string[], fallback: unknown): unknown => {
  if (!isObject(value) || Array.isArray(value)) return value;
  const [step, ...rest] = steps as [string, ...string[]];
  if (!rest.length) return value[step] === undefined ? { ...value, [step]: fallback } : value;
  const inner = value[step];
  const next = filled(inner, rest, fallback);
  return next === inner ? value : { ...value, [step]: next };
};

/** What a list read in `into` (or `remove: { from }`) is on the server: its field's name and argument values (see `ListAt.values`). */
export function serverListOf(into: Record<string, unknown>): Pick<ListAt, 'field' | 'values' | 'defaults'> {
  if (typeof into.key !== 'string') return {};
  const field = ALIAS.exec(into.key)?.[1];
  const defaults = isObject(into.defaults) ? into.defaults : undefined;
  // Without `args` or `defaults` (compiled before they were written out, or a field read without arguments that has no
  // defaults): by its response key, as then. A compiled read without arguments has its field's name as its key, and a
  // read with them an alias, so the key alone is that list.
  if (!('args' in into) && defaults === undefined) return {};
  return { field: field ?? into.key, values: argumentsKey(into.args, defaults), ...(defaults ? { defaults } : {}) };
}

/** The value a field's arguments have at a path (`filter.status`), with the query's variables. */
function argumentAt(field: FieldNode, path: string, variables: Readonly<Record<string, unknown>> | undefined): unknown {
  const [name, ...rest] = path.split('.');
  const argument = field.arguments?.find((candidate) => candidate.name.value === name);
  let value: unknown = argument ? valueOf(argument.value, variables) : undefined;
  for (const step of rest) value = isObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[step] : undefined;
  return value;
}

/** Whether a key's data has the list an insert names. */
export function hasList(store: Store, inserted: Inserted, key: number, data: unknown): boolean {
  let parent = inserted.parent;
  let name = inserted.key;
  if (inserted.feed !== undefined) {
    const target = feedTargetOf(inserted, refetchedPageOf(inserted));
    if (!target) return false;
    if ('page' in target) return target.page === key || mirrorPage(inserted, target, key) !== undefined;
    if (target.except(key)) return false;
    if ('place' in target) return target.place.key === key;
    parent = target.parent;
    name = target.key;
  } else if (inserted.place) return inserted.place.key === key;
  if (!isObject(data) || name === undefined) return false;
  // A feed's page one in its parent's object: by its response key. Any other list: as `namesOf` finds it.
  const has = inserted.feed !== undefined ? (object: Record<string, unknown>) => name! in object : (object: Record<string, unknown>) => namesOf(inserted, object, store.variables.get(key)).length > 0;
  if (parent === null) return has(data);
  const search = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(search);
    if (!isObject(value)) return false;
    if (entityOf(value, store.typenames) === parent && has(value)) return true;
    return Object.values(value).some(search);
  };
  return search(data);
}

/** The items of a list's value: a list, or a connection's nodes (its edges' or its own). */
export function itemsOf(value: unknown): readonly unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return undefined;
  if (Array.isArray(value.edges)) return value.edges.map((edge) => (isObject(edge) ? edge.node : edge));
  return Array.isArray(value.nodes) ? value.nodes : undefined;
}

/** The lists outside a feed (see `ListAt`) that a query key's data shows: each as its items. */
export function listsIn(store: Store, list: ListAt, key: number, data: unknown): (readonly unknown[])[] {
  const name = list.key;
  if (name === undefined || !isObject(data)) return [];
  if (list.place) {
    if (list.place.key !== key) return [];
    let at: unknown = data;
    for (const step of list.place.path) at = isObject(at) || Array.isArray(at) ? (at as Record<string | number, unknown>)[step] : undefined;
    const items = isObject(at) ? itemsOf(at[name]) : undefined;
    return items ? [items] : [];
  }
  const asked = store.variables.get(key);
  const found: (readonly unknown[])[] = [];
  const collect = (object: Record<string, unknown>) => {
    for (const each of namesOf(list, object, asked)) {
      const items = itemsOf(object[each]);
      if (items) found.push(items);
    }
  };
  if (list.parent === null) {
    collect(data);
    return found;
  }
  const search = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(search);
    if (!isObject(value)) return;
    if (entityOf(value, store.typenames) === list.parent) collect(value);
    Object.values(value).forEach(search);
  };
  search(data);
  return found;
}

/** How many items the list shows at most on screen now (0 where it shows nowhere). */
export function shownLength(store: Store, list: ListAt): number {
  let most = 0;
  for (const view of store.views) for (const [key, data] of view.shown()) for (const items of listsIn(store, list, key, data)) most = Math.max(most, items.length);
  return most;
}

/** The feed `insert.into` names, as `startPages()` handed it out: its page keys, first to last (see pages.ts). */
/** Whether a path in data is the one a place names. */
export const sameTrail = (trail: readonly (string | number)[], path: readonly (string | number)[]) =>
  trail.length === path.length && trail.every((step, index) => step === path[index]);

/**
 * Where a list a definition handed out shows (`insert: { into: timeline }`, timeline =
 * `startQuery(timelineQuery, id)`), found by identity in what the mounted views show (as
 * received, or as last patched): the object it is a field of, its response key, the query
 * key and path to that object, and the values the field's argument variables have in that
 * query (a list read with other values is another list). Undefined when nothing shows it:
 * a fallback the code made (`?? []`), or a view that is gone.
 */
/**
 * The list `remove.from` names, as the compiler wrote it (see `insert.into`): where it shows,
 * found as an insert's is. Undefined where its parent has no key on screen or it shows nowhere.
 */
export function readListOf(store: Store, from: Record<string, unknown>, entities: OperationArtifact['entities']): Scoped['list'] {
  const listed = 'list' in from ? listPlaceOf(store, from.list) : undefined;
  const parent = listed ? (listed.place.path.length ? keyOf(listed.parent, entities) : null) : from.parent === null ? null : keyOf(from.parent, entities);
  const place = listed && parent === undefined ? listed.place : undefined;
  if (parent === undefined && !place) return undefined;
  return {
    parent: parent === null ? null : parent?.key,
    parentType: parent ? { typename: parent.typename, keys: Object.keys(parent.keys) } : undefined,
    place,
    key: listed ? listed.key : typeof from.key === 'string' ? from.key : undefined,
    variables: listed ? listed.variables : variablesOf(from),
    argumentValues: argumentValuesOf(from),
    ...(listed ? listed.server : serverListOf(from)),
  };
}

export function listPlaceOf(store: Store, list: unknown): { parent: unknown; key: string; place: Place; variables: Record<string, string> | undefined; server: Pick<ListAt, 'field' | 'values'> } | undefined {
  const target = unguarded(list);
  if (typeof target !== 'object' || target === null) return undefined;
  for (const view of store.views) {
    for (const [key, data] of view.shown()) {
      const patched = typeof data === 'object' && data !== null ? memos.get(data)?.value : undefined;
      const shown = [data, ...(patched !== undefined && patched !== data ? [patched] : [])];
      for (const each of shown) {
        const path = pathTo(each, target, []);
        const name = path?.at(-1);
        if (!path || typeof name !== 'string') continue;
        const at = path.slice(0, -1);
        const parent = at.reduce<unknown>((value, step) => (isObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[step] : undefined), each);
        const asked = store.variables.get(key);
        const names = new Set<string>();
        const collect = (node: ValueNode) => {
          if (node.kind === 'Variable' && node.name) names.add(node.name.value);
          for (const item of node.values ?? []) collect(item);
          for (const field of node.fields ?? []) collect(field.value);
        };
        const fields = asked?.document ? fieldsOf(asked.document).get(name) ?? [] : [];
        for (const field of fields) for (const argument of field.arguments ?? []) collect(argument.value);
        const variables = names.size ? Object.fromEntries([...names].map((variable) => [variable, stringifyVariables(asked?.variables?.[variable])])) : undefined;
        // What the list is on the server, from the field the query read it with.
        const server = fields[0] ? { field: fields[0].name.value, values: valuesOf(fields[0], asked?.variables, undefined) } : {};
        return { parent, key: name, place: { key, path: at }, variables, server };
      }
    }
  }
  return undefined;
}

/**
 * The variables the read in `insert.into` gave its arguments, as urql writes them: the
 * compiler passes the argument object the code computed (`args`) and, in `paths`, each
 * path into it paired with the variable the query sends for it.
 */
export function variablesOf(into: Record<string, unknown>): Record<string, string> | undefined {
  const { args, paths } = into;
  if (!Array.isArray(paths) || !paths.length) return undefined;
  const out: Record<string, string> = {};
  for (let index = 0; index + 1 < paths.length; index += 2) {
    let value: unknown = args;
    for (const step of String(paths[index]).split('.')) value = isObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[step] : undefined;
    out[String(paths[index + 1])] = stringifyVariables(value);
  }
  return out;
}

/**
 * The values the read in `insert.into` gave the field's arguments where a fragment reads
 * the list: `fields` lists the paths into the argument object (`args`) the compiler found
 * variables at.
 */
export function argumentValuesOf(into: Record<string, unknown>): Record<string, string> | undefined {
  const { args, fields } = into;
  if (!Array.isArray(fields) || !fields.length) return undefined;
  const out: Record<string, string> = {};
  for (const path of fields) {
    let value: unknown = args;
    for (const step of String(path).split('.')) value = isObject(value) || Array.isArray(value) ? (value as Record<string, unknown>)[step] : undefined;
    out[String(path)] = stringifyVariables(value);
  }
  return out;
}
