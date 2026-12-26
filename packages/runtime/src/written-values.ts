/**
 * The values a call writes: a mutation's optimistic value (`optimistic`) and `patch`, which show
 * on screen while it runs and, where the result does not carry them, until data from after it.
 * The store of mutations (optimistic.ts) hands the fields they write to this part, which
 * `installPatches()` (patches.ts) puts in the runtime's slot. Results alone need none of it: their
 * objects are values and references (`Ref`) the store writes itself.
 */
import type { OperationArtifact } from './index.ts';
import {
  ALIAS, Ref, Refs, UNCARRIED, Written, asArray, deciding, entityKey, entityOf, equal, fieldsNamed, isObject, memberOf, unshaped, valueAt, valueOf,
  writesShown, writtenAt, type Entity, type OptimisticShape, type OptimisticValue, type Overlay, type Request, type Shapes, type Store,
} from './optimistic.ts';
import type { Asked } from './views.ts';

/** What an application of the overlays (optimistic.ts `apply`) hands the written values: its pass over the data. */
export interface Pass {
  readonly typenames: ReadonlyMap<string, readonly string[]>;
  readonly shapes: Shapes | undefined;
  readonly used: unknown[];
  readonly variables: Asked | undefined;
  readonly visit: (value: unknown, path: string, trail?: readonly (string | number)[], typed?: string) => unknown;
  readonly write: (field: unknown, current: unknown, own: string | undefined, name: string, path: string, trail: readonly (string | number)[] | undefined, typed: string) => unknown;
  readonly at: (path: string, name: string) => string;
}

/** The written fields of one pass over a key's data: what each shows where the data has it, and in an object built from the overlay. */
function pass({ typenames, shapes, used, variables, visit, write, at }: Pass) {
  // The query's document, which names it where a written value cannot show (`unshaped`).
  const document = variables?.document;
  /** The arguments the query reads the field at a response key with, by its document and variables. */
  const argumentsOf = (key: string): Record<string, unknown> => {
    const document = variables?.document;
    const node = document ? fieldsNamed(document).get(key)?.[0] : undefined;
    return Object.fromEntries((node?.arguments ?? []).map((arg) => [arg.name.value, valueOf(arg.value, variables?.variables)]));
  };
  /** A value written for a field at a response key: a function of the arguments called with the query's. */
  const valueFor = (written: unknown, key: string): unknown =>
    typeof written === 'function' ? (written as (args: Record<string, unknown>) => unknown)(argumentsOf(key)) : written;

  /**
   * A field written whole, built to what the query selects there: the result's value where it
   * carries the response key (and has what the query reads), else the written one; undefined
   * where neither has what the query reads (it shows its own).
   */
  const whole = (field: Whole, current: unknown, own: string | undefined, key: string, path: string, typed: string): unknown => {
    const given = valueFor(field.written, key);
    if (field.carried) {
      // The result's value, and where it lacks a read (one with a variable argument), the written
      // value's at the same place: the server's word where it has one.
      const missed = { written: false };
      const built = field.carried.has(key) ? fit(field.carried.get(key), current, path, typed, given, missed) : undefined;
      if (built !== undefined) {
        if (missed.written) used.push(UNCARRIED, own, key);
        used.push(own, key, field);
        return equal(built, current) ? current : built;
      }
      used.push(UNCARRIED, own, key);
    }
    const built = fit(given, current, path, typed);
    if (built === undefined) return undefined;
    used.push(own, key, field);
    return equal(built, current) ? current : built;
  };

  /**
   * A value built to what the query selects: `current`, the data there, or the query's shape where
   * it has none. With `written` (the result's value being built), a field the result lacks comes
   * from the written value at the same place, an item of a list from the one at its index when
   * both lists are as long, and `missed` says one did.
   */
  const fit = (value: unknown, current: unknown, path: string, typed: string, written?: unknown, missed?: { written: boolean }): unknown => {
    if (value === undefined || value === null) return value;
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      const beside = Array.isArray(written) && written.length === value.length ? written : undefined;
      for (const [index, item] of value.entries()) {
        if (!isObject(item)) {
          out.push(item);
          continue;
        }
        const member = typeof item.__typename === 'string' ? item.__typename : undefined;
        const sample = Array.isArray(current) ? current.find((each) => isObject(each) && (member === undefined || each.__typename === member)) : undefined;
        const shaped = member !== undefined && isObject(shapes?.[`${typed}|${member}`]) ? `${typed}|${member}` : typed;
        const form = isObject(sample) ? sample : shapes?.[shaped];
        if (!isObject(form)) unshaped(document, typed, 'an empty list');
        const built = isObject(form) ? fitObject(item, form, path, isObject(sample) ? typed : shaped, beside?.[index], missed) : undefined;
        if (built === undefined) return undefined;
        out.push(built);
      }
      return out;
    }
    if (isObject(value)) {
      const form = isObject(current) ? current : shapes?.[typed];
      if (!isObject(form)) unshaped(document, typed, 'null');
      return isObject(form) ? fitObject(value, form, path, typed, written, missed) : undefined;
    }
    return value;
  };
  const fitObject = (
    value: Record<string, unknown>,
    form: Readonly<Record<string, unknown>>,
    path: string,
    typed: string,
    written?: unknown,
    missed?: { written: boolean },
  ): Record<string, unknown> | undefined => {
    const fallback = isObject(written) && (written.__typename === undefined || written.__typename === value.__typename) ? written : undefined;
    const member = typeof value.__typename === 'string' ? value.__typename : undefined;
    const template = member === undefined ? form : memberOf(form, member);
    if (!template) return undefined;
    if (member !== undefined && typeof template.__typename === 'string' && template.__typename !== member) {
      // An item of another member than the data's: the query's shape of that member.
      const shaped = shapes?.[`${typed}|${member}`];
      return isObject(shaped) && shaped !== form ? fitObject(value, shaped, path, `${typed}|${member}`, written, missed) : undefined;
    }
    const out: Record<string, unknown> = {};
    for (const name of Object.keys(template)) {
      if (name === '__typename') {
        const typename = member ?? template.__typename;
        if (typeof typename !== 'string') return undefined;
        out[name] = typename;
        continue;
      }
      let given = valueFor(valueAt(value, name), name);
      let beside = fallback && valueFor(valueAt(fallback, name), name);
      if (given === undefined && beside !== undefined && missed) {
        missed.written = true;
        given = beside;
        beside = undefined;
      }
      if (given === undefined) return undefined;
      if (given === null) {
        out[name] = null;
        continue;
      }
      if (isObject(given) || (Array.isArray(given) && given.some((item) => isObject(item)))) {
        const nested = template[name];
        const child = fit(given, isObject(nested) || Array.isArray(nested) ? nested : undefined, at(path, name), at(typed, name), beside, missed);
        if (child === undefined) return undefined;
        out[name] = child;
      } else out[name] = given;
    }
    return out;
  };

  /**
   * What an object read with arguments shows at a response key: the result's where it carries the
   * key, else the written object (a function's for the query's arguments), and the key is marked
   * as one the result does not carry.
   */
  const partAt = (field: Parts, own: string | undefined, key: string): Part | undefined => {
    const carried = field.carried?.get(key);
    if (carried) return carried;
    if (field.carried) used.push(UNCARRIED, own, key);
    const given = valueFor(field.written, key);
    return isObject(given) ? collectPart(given, given, false, field.value, new Map()) : undefined;
  };

  /** An object without key fields written in an object with them: its written fields, where the query shows it. */
  const part = (field: Part, current: unknown, own: string | undefined, path: string, trail: readonly (string | number)[] | undefined, typed: string): unknown => {
    if (!isObject(current)) return current;
    let out = current;
    for (const name of Object.keys(current)) {
      const found = writtenAt(field.fields, name);
      const next = found
        ? write(found.field, current[name], own, name, at(path, name), trail && [...trail, name], at(typed, name))
        : visit(current[name], at(path, name), trail && [...trail, name], at(typed, name));
      if (next === current[name]) continue;
      if (out === current) out = { ...current };
      out[name] = next;
    }
    return out;
  };


  /**
   * A list written as references, from this query's own objects of the list: undefined where it
   * does not have each of them (it shows what it has until the mutation returns).
   */
  const arrange = (field: Refs, current: unknown, path: string, trail: readonly (string | number)[] | undefined, typed = path): unknown[] | undefined => {
    if (!Array.isArray(current)) return undefined;
    const byKey = new Map<string, unknown>();
    for (const item of current) {
      const key = isObject(item) ? entityOf(item, typenames) : undefined;
      if (key !== undefined) byKey.set(key, item);
    }
    if (!field.entities.every((key) => key === null || byKey.has(key))) return undefined;
    used.push(field);
    // A `null` item is shown where the written list has it.
    const out = field.entities.map((key, index) => (key === null ? null : visit(byKey.get(key), path, trail && [...trail, index], typed)));
    return out.length === current.length && out.every((item, index) => item === current[index]) ? current : out;
  };
  /** What a written field shows in place of `current`, the data at `path` (see optimistic.ts `write`). */
  const shown = (field: Written, current: unknown, own: string | undefined, name: string, path: string, trail: readonly (string | number)[] | undefined, typed: string): unknown => {
    if (field instanceof Refs) return arrange(field, current, path, trail, typed) ?? visit(current, path, trail, typed);
    if (field instanceof Whole) return whole(field, current, own, name, path, typed) ?? visit(current, path, trail, typed);
    if (field instanceof Part) return part(field, current, own, path, trail, typed);
    const each = partAt(field as Parts, own, name);
    return each ? part(each, current, own, path, trail, typed) : visit(current, path, trail, typed);
  };

  /**
   * A written field of the overlay's object `target` built to `template`, the data's value at
   * `name` or the query's shape there (see optimistic.ts `build`): undefined where it cannot be.
   */
  const built = (field: Written, template: unknown, target: string, name: string, path: string, typed: string): unknown => {
    if (field instanceof Whole) return whole(field, template, target, name, at(path, name), at(typed, name));
    // From the list the data shows of the object; a shape has none.
    if (field instanceof Refs) return arrange(field, template, at(path, name), undefined, at(typed, name));
    if (!isObject(template)) return undefined;
    const each = field instanceof Part ? field : partAt(field as Parts, target, name);
    return each && part(each, template, target, at(path, name), undefined, at(typed, name));
  };

  return { shown, built };
}

/** The objects a call's optimistic value and `patch` write: all of them, the optimistic value's own, and the patch's. */
function overlayValues(artifact: OperationArtifact, request: Request): { entities: Map<string, Entity>; own: Map<string, Entity>; patched: Map<string, Entity> } {
  const shape = artifact.optimistic;
  const entities = new Map<string, Entity>();
  if (shape?.typed) {
    for (const item of asArray(request.optimistic)) {
      const typename = isObject(item) && typeof item.__typename === 'string' ? item.__typename : undefined;
      const typed = typename === undefined ? undefined : shape.typed[typename];
      if (typed) collect(item, item, typed, entities);
    }
  } else if (shape && request.optimistic !== undefined) {
    collect(request.optimistic, request.optimistic, shape, entities);
  }
  const own = new Map(entities);
  // `patch`: objects the result does not return, written as a typed patch is. Where the
  // optimistic value writes the same field of the same object, its value shows.
  const patched = new Map<string, Entity>();
  const typed = artifact.patch?.typed;
  if (typed) {
    for (const item of asArray(request.patch)) {
      const typename = isObject(item) && typeof item.__typename === 'string' ? item.__typename : undefined;
      const each = typename === undefined ? undefined : typed[typename];
      if (each) collect(item, item, each, patched);
    }
  }
  for (const [key, entity] of patched) {
    const written = entities.get(key);
    if (!written) entities.set(key, { ...entity, fields: new Map(entity.fields) });
    else for (const [name, value] of entity.fields) if (!written.fields.has(name)) written.fields.set(name, value);
  }
  return { entities, own, patched };
}

/**
 * A field written whole: a list of objects without key fields, or a field with arguments. Each
 * query shows it built to what it selects there, from `carried` (once the result is in: the
 * result's value by response key) where the result has that key, else from the written value
 * (whose functions of arguments are called with each read's arguments).
 */
class Whole extends Written {
  readonly written: unknown;
  readonly args: boolean;
  readonly carried: ReadonlyMap<string, unknown> | undefined;
  constructor(written: unknown, args: boolean, carried?: ReadonlyMap<string, unknown>) {
    super();
    this.written = written;
    this.args = args;
    this.carried = carried;
  }
}

/** An object without key fields written in an object with them: its fields, patched where a query shows the object. */
class Part extends Written {
  readonly args = false;
  readonly fields: ReadonlyMap<string, unknown>;
  constructor(fields: ReadonlyMap<string, unknown>) {
    super();
    this.fields = fields;
  }
}

/**
 * An object without key fields read with arguments, patched under each response key a query reads
 * it with (`labels_1a2b3c4d`): `written` (an object, or a function of the arguments), and once the
 * result is in, what it carries by response key.
 */
class Parts extends Written {
  readonly args = true;
  readonly written: unknown;
  readonly value: OptimisticValue;
  readonly carried: ReadonlyMap<string, Part> | undefined;
  constructor(written: unknown, value: OptimisticValue, carried?: ReadonlyMap<string, Part>) {
    super();
    this.written = written;
    this.value = value;
    this.carried = carried;
  }
}

/**
 * The objects of a literal, with the values `source` has at the same places: the
 * literal itself while the mutation runs, the mutation's result once it is in. Fields
 * left `undefined` in the literal are not written.
 */
function collect(literal: unknown, source: unknown, shape: OptimisticShape, out: Map<string, Entity>): string | undefined {
  if (!isObject(literal) || !isObject(source)) return undefined;
  if (shape.members) {
    const own = shape.members[String(literal.__typename)];
    return own && collect(literal, source, own, out);
  }
  const names = Object.keys(shape.keys);
  if (!names.length) {
    // A payload without key fields: only the way to the objects inside it. Where the
    // result has `null` or another object, the literal's object is not confirmed.
    for (const [name, nested] of Object.entries(shape.fields ?? {})) collect(literal[name], source[name], nested, out);
    return undefined;
  }
  const typename = typeof source.__typename === 'string' ? source.__typename : names.length === 1 ? names[0]! : undefined;
  const keyNames = typename === undefined ? undefined : shape.keys[typename];
  if (!keyNames) return undefined;
  const values = keyNames.map((name) => source[name]);
  if (values.some((value) => value === undefined || value === null)) return undefined;
  const key = entityKey(typename!, values);
  let entity = out.get(key);
  if (!entity) {
    entity = { typename: typename!, keys: Object.fromEntries(keyNames.map((name, index) => [name, values[index]])), fields: new Map() };
    out.set(key, entity);
  }
  for (const name of Object.keys(literal)) {
    if (name === '__typename' || keyNames.includes(name) || literal[name] === undefined) continue;
    const written = shape.values?.[name];
    if (written) {
      const value = collectValue(literal[name], literal === source ? undefined : source, name, written, out);
      if (value !== undefined) entity.fields.set(name, value);
      continue;
    }
    if (!(name in source)) continue;
    const nested = shape.fields?.[name];
    const value = source[name];
    const items = shape.lists?.[name];
    if (items) {
      // References: each object's key, and `null` where the list holds one (it keeps its place);
      // an object without its key fields (or not an object) and the list is not written.
      const types = Object.keys(items);
      const entities = Array.isArray(value) ? value.map((item) => {
        if (item === null) return null;
        if (!isObject(item)) return undefined;
        const typename = typeof item.__typename === 'string' ? item.__typename : types.length === 1 ? types[0]! : undefined;
        const keys = typename === undefined ? undefined : items[typename];
        const values = keys?.map((key) => item[key]);
        return values && !values.some((each) => each === undefined || each === null) ? entityKey(typename!, values) : undefined;
      }) : [undefined];
      if (!entities.includes(undefined)) entity.fields.set(name, new Refs(entities as (string | null)[], items));
      continue;
    }
    if (nested && isObject(literal[name]) && isObject(value)) {
      const child = collect(literal[name], value, nested, out);
      if (child) entity.fields.set(name, new Ref(child));
    } else if (isObject(value) && '__typename' in value && !isObject(literal[name])) {
      // Written as `null`, the field selects only `__typename`: the object the server
      // returned instead is not one the screen can show, so the query's data stays.
      continue;
    } else if (nested && value !== null && !isObject(value)) {
      // An object field written as a condition whose arm is not an object (`c && { ... }`
      // with c false): only null or an object can stand there.
      continue;
    } else {
      entity.fields.set(name, value);
    }
  }
  return key;
}

/**
 * A field written as a value (see `OptimisticValue`): `holder` is the result's object that has
 * it once the result is in (undefined while the mutation runs). A field written whole carries
 * the result's value under each response key it has; an object patched, its written fields as
 * the result has them (objects with key fields in it are entities of their own).
 */
function collectValue(written: unknown, holder: Record<string, unknown> | undefined, name: string, value: OptimisticValue, out: Map<string, Entity>): unknown {
  if (value.whole) {
    if (!holder) return new Whole(written, !!value.args);
    const carried = new Map<string, unknown>();
    for (const key of Object.keys(holder)) if (key === name || (value.args && ALIAS.exec(key)?.[1] === name)) carried.set(key, holder[key]);
    return new Whole(written, !!value.args, carried);
  }
  if (value.args) {
    if (typeof written !== 'function' && !isObject(written)) return written === null ? null : undefined;
    if (!holder) return new Parts(written, value);
    // The result's object under each response key it has: its fields (what the call wrote, as the result has them).
    const carried = new Map<string, Part>();
    for (const key of Object.keys(holder)) {
      const source = holder[key];
      if ((key !== name && ALIAS.exec(key)?.[1] !== name) || !isObject(source)) continue;
      const each = collectPart(isObject(written) ? written : source, source, true, value, out);
      if (each) carried.set(key, each);
    }
    return new Parts(written, value, carried);
  }
  if (!isObject(written)) return written === null ? null : undefined;
  const source = holder ? holder[name] : written;
  if (!isObject(source)) return source === null ? null : undefined;
  return collectPart(written, source, !!holder, value, out);
}

/** The written fields of an object patched (see `Part`), as `source` has them: the written object, or the result's. */
function collectPart(written: Record<string, unknown>, source: Record<string, unknown>, result: boolean, value: OptimisticValue, out: Map<string, Entity>): Part {
  const holder = result ? source : undefined;
  const fields = new Map<string, unknown>();
  for (const key of Object.keys(written)) {
    if (key === '__typename' || written[key] === undefined) continue;
    const below = value.values?.[key];
    if (below) {
      const each = collectValue(written[key], holder ? source : undefined, key, below, out);
      if (each !== undefined) fields.set(key, each);
      continue;
    }
    if (!(key in source)) continue;
    const nested = value.fields?.[key];
    if (nested && isObject(written[key]) && isObject(source[key])) {
      const child = collect(written[key], source[key], nested, out);
      if (child) fields.set(key, new Ref(child));
    } else if (!nested || source[key] === null) fields.set(key, source[key]);
  }
  return new Part(fields);
}

/**
 * Once the result is in: the fields of `patch` it does not carry, and for each key on screen
 * that shows one, why it is asked again (`patch writes Ticket.commentCount`).
 */
function uncarry(store: Store, overlay: Overlay, carried: ReadonlyMap<string, Entity>): void {
  const uncarried = new Map<string, Entity>();
  for (const [key, entity] of overlay.patched) {
    const returned = carried.get(key);
    const fields = new Map([...entity.fields].filter(([name]) => !returned?.fields.has(name)));
    if (fields.size) uncarried.set(key, { ...entity, fields });
  }
  overlay.uncarried = uncarried;
  const typenames = new Map(store.typenames);
  for (const entity of uncarried.values()) typenames.set(entity.typename, Object.keys(entity.keys));
  const rules = new Map<number, string>();
  if (uncarried.size) {
    for (const view of deciding(store)) {
      for (const [key, data] of view.shown()) {
        const field = rules.has(key) ? undefined : writesShown(data, uncarried, typenames);
        if (field) rules.set(key, `patch writes ${field}`);
      }
    }
  }
  overlay.rules = rules;
}

/** What the store of mutations asks of the written values (see `installPatches`). */
export const values = { pass, overlay: overlayValues, collect, uncarry };
export type Values = typeof values;
