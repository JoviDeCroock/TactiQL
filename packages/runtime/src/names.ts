/**
 * The names of fields sent under response keys of their own. The types of a union or interface can return one field
 * differently (`Run.status: RunStatus!`, `Backfill.status: BulkStatus!`), which GraphQL does not let one key hold: the
 * compiler sends each under a key of its own (`status_3f1c09ab: status`) and writes which name each stands for
 * (`OperationArtifact.names`). Every result gets the names back as the client hands it out, before the cache's data
 * reaches a view or a store. Code that reads the document as it is sent looks the keys up in `names` too. Code the
 * compiler writes calls `installNames()` in the modules whose operations have such fields; an app without any does not
 * ship this.
 */
import type { OperationResult } from '@urql/core';
import { features } from './features.ts';
import { isPlain } from './guard.ts';

type Names = Readonly<Record<string, string>>;

/** Per operation, the data each object of a result became: a cache hands out the same objects again. */
const named = new WeakMap<Names, WeakMap<object, unknown>>();

/** Two selections of one field, under its name and under a key of its own: what each has of it. */
function together(one: unknown, other: unknown): unknown {
  if (Array.isArray(one) && Array.isArray(other)) return one.map((item, index) => together(item, other[index]));
  if (!isPlain(one) || !isPlain(other)) return one ?? other;
  const out: Record<string, unknown> = { ...one };
  for (const [key, field] of Object.entries(other)) out[key] = key in out ? together(out[key], field) : field;
  return out;
}

/** The value with the names back; itself where none of its fields was renamed. */
function restored(names: Names, value: unknown, known: WeakMap<object, unknown>): unknown {
  const list = Array.isArray(value);
  if (!list && !isPlain(value)) return value;
  const seen = known.get(value);
  if (seen !== undefined) return seen;
  let out: unknown = value;
  if (list) {
    const items = value.map((item) => restored(names, item, known));
    if (items.some((item, index) => item !== value[index])) out = items;
  } else {
    const fields: Record<string, unknown> = {};
    let changed = false;
    for (const [key, given] of Object.entries(value)) {
      const name = Object.hasOwn(names, key) ? names[key]! : key;
      const field = restored(names, given, known);
      changed ||= name !== key || field !== given;
      fields[name] = Object.hasOwn(fields, name) ? together(fields[name], field) : field;
    }
    if (changed) out = fields;
  }
  known.set(value, out);
  if (out !== value) known.set(out as object, out);
  return out;
}

function restore(names: Names, result: OperationResult): void {
  let known = named.get(names);
  if (!known) named.set(names, (known = new WeakMap()));
  result.data = restored(names, result.data, known);
  for (const error of result.error?.graphQLErrors ?? []) {
    const path = error.path as (string | number)[] | undefined;
    if (path?.some((step) => Object.hasOwn(names, step))) {
      Object.assign(error, { path: path.map((step) => (typeof step === 'string' && Object.hasOwn(names, step) ? names[step]! : step)) });
    }
  }
}

/** Fills the runtime's slot for the names of fields sent under keys of their own: installing it twice keeps the first. */
export function installNames(): void {
  features.names ??= restore;
}
