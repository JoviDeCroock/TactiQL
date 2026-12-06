/**
 * Optimistic updates: while a mutation called with `optimistic` runs, the objects its
 * literal names show the values it gives, in every mounted query and feed of the
 * client. The store keeps a stack of overlays per urql client, ordered by when their
 * mutations started; `patch` applies them where `startQuery()` and `startPages()` hand
 * out data, copying only along the paths to the objects they change.
 *
 * The hard part is letting go. A mutation that succeeded leaves its overlay in place,
 * holding the values the server returned, until each query that shows the object has
 * data at least as new as the mutation: data that agrees with it (rule 1), data from a
 * request sent after the mutation settled (rule 2), or no one showing the query any
 * more (rule 3). A query with data from before that disagrees, and nothing newer on
 * its way, is requested again (rule 4, and the fetch that swallowed the cache's
 * refetch: urql drops a request for a query that is in flight already). While a
 * request from before is still on its way, the overlay stays, so its late answer
 * cannot bring the old value back.
 *
 * That needs to know which request a result answers: urql can have two requests for
 * one query in flight (a fetch, and the refetch the cache asks for once a mutation
 * returns), and they can answer in any order. While any overlay exists, the store
 * gives each query operation a stamp that its result carries along (the operation's
 * context is copied, not replaced, on the way through the exchanges), and numbers it
 * when it reaches the exchanges on the client's `operations$`. Requests from before
 * the first overlay carry no stamp; whether one may still be on its way is known from
 * what the views last received (stale, or still fetching).
 *
 * With no overlay, nothing of this runs: `patch` returns the data it is given, and the
 * client is left as it is.
 */
import { makeOperation, type Client, type Operation } from '@urql/core';
import type { OperationArtifact } from './index.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * What the compiler passes, in the artifact of a mutation called with `optimistic`,
 * for each object written in the literal: how to identify it, and which of its fields
 * hold other objects written in the literal.
 */
export interface OptimisticShape {
  /** Key field names by typename: one entry for an object type, one per possible type of an abstract one. */
  readonly keys: Readonly<Record<string, readonly string[]>>;
  /** Fields whose value is an object literal, with that object's shape. */
  readonly fields?: Readonly<Record<string, OptimisticShape>>;
}

/** A field whose value is another object of the overlay, by its entity key. */
class Ref {
  readonly entity: string;
  constructor(entity: string) {
    this.entity = entity;
  }
}

/** An object the overlay names: its typename and key values, and the fields it sets. */
interface Entity {
  typename: string;
  keys: Record<string, unknown>;
  fields: Map<string, unknown>;
}

interface Overlay {
  /** Order of the mutation's start: later overlays win per field. */
  readonly seq: number;
  /** Bumped when the values change (the server's replace the literal's), for memoization. */
  rev: number;
  readonly name: string;
  readonly shape: OptimisticShape;
  readonly literal: unknown;
  entities: Map<string, Entity>;
  confirmed: boolean;
  /** The store's clock when the mutation's result came out of the exchanges. */
  settled: number;
  /** Once confirmed: the query keys it still applies to. */
  readonly held: Set<number>;
  /** Per held key: how many results from requests sent after the mutation settled arrived. */
  readonly later: Map<number, number>;
}

/** What the store knows about the requests of one query key, by the store's clock. */
interface KeyState {
  /** Network requests sent while the store was active, not answered yet: by stamp. */
  pending: Set<number>;
  /** A request from before the store became active may still be on its way: the view was loading then. */
  unknown: boolean;
  /** The stamp of the request the data on screen answers; -1 for one from before the store was active. */
  answer: number;
}

/** What a query operation carries in its context while the store is active: when it reached the exchanges. */
interface Stamp {
  at: number;
}

/**
 * A mounted `startQuery()` call site or `startPages()` feed. Views register while
 * mounted, whether or not any overlay exists, so a mutation can reach what is on screen.
 */
export interface View {
  /** The query keys this view shows, with the response data it last received for each. */
  shown(): Iterable<readonly [key: number, data: unknown]>;
  /** Whether the view last received a result for the key that is being refreshed, or none yet. */
  loading(key: number): boolean;
  /** The overlays changed: render again if what this view shows changes. */
  changed(): void;
  /** Requests the key again from the network, keeping what is shown until it is in. */
  reexecute(key: number): void;
}

interface Store {
  readonly client: Client;
  overlays: Overlay[];
  /** Bumped whenever what `patch` returns may change. */
  version: number;
  readonly views: Set<View>;
  /** Counts the operations seen on `operations$` while active. */
  clock: number;
  keys: Map<number, KeyState>;
  /** Stops listening to `operations$` and stamping operations; set while there are overlays. */
  stop: (() => void) | undefined;
  /** Key fields by typename, over every overlay: how to recognize their objects in data. */
  typenames: Map<string, readonly string[]>;
  /** Keys asked again because a result from before a mutation disagreed with it. */
  readonly reexecuting: Set<number>;
  notifying: boolean;
}

const stores = new WeakMap<Client, Store>();
let sequence = 0;

function storeOf(client: Client): Store {
  let store = stores.get(client);
  if (!store) {
    store = {
      client,
      overlays: [],
      version: 0,
      views: new Set(),
      clock: 0,
      keys: new Map(),
      stop: undefined,
      typenames: new Map(),
      reexecuting: new Set(),
      notifying: false,
    };
    stores.set(client, store);
  }
  return store;
}

// ---------------------------------------------------------------------------
// Overlays from literals and results
// ---------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const entityKey = (typename: string, values: readonly unknown[]) => `${typename}:${JSON.stringify(values)}`;

/**
 * The objects of a literal, with the values `source` has at the same places: the
 * literal itself while the mutation runs, the mutation's result once it is in. Fields
 * left `undefined` in the literal are not written.
 */
function collect(literal: unknown, source: unknown, shape: OptimisticShape, out: Map<string, Entity>): string | undefined {
  if (!isObject(literal) || !isObject(source)) return undefined;
  const names = Object.keys(shape.keys);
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
    if (name === '__typename' || keyNames.includes(name) || literal[name] === undefined || !(name in source)) continue;
    const nested = shape.fields?.[name];
    const value = source[name];
    if (nested && isObject(literal[name]) && isObject(value)) {
      const child = collect(literal[name], value, nested, out);
      if (child) entity.fields.set(name, new Ref(child));
    } else if (isObject(value) && '__typename' in value && !isObject(literal[name])) {
      // Written as `null`, the field selects only `__typename`: the object the server
      // returned instead is not one the screen can show, so the query's data stays.
      continue;
    } else {
      entity.fields.set(name, value);
    }
  }
  return key;
}

function rebuildTypenames(store: Store): void {
  store.typenames = new Map();
  for (const overlay of store.overlays) {
    for (const entity of overlay.entities.values()) store.typenames.set(entity.typename, Object.keys(entity.keys));
  }
}

// ---------------------------------------------------------------------------
// Patching
// ---------------------------------------------------------------------------

interface Field {
  value: unknown;
  /** Which overlay, at which revision, the value comes from. */
  tag: string;
}

interface Merged {
  fields: Map<string, Map<string, Field>>;
  entities: Map<string, Entity>;
}

/** The overlays' fields per object, later overlays winning per field. */
function merge(overlays: readonly Overlay[]): Merged {
  const fields = new Map<string, Map<string, Field>>();
  const entities = new Map<string, Entity>();
  for (const overlay of overlays) {
    for (const [key, entity] of overlay.entities) {
      entities.set(key, entity);
      let merged = fields.get(key);
      if (!merged) fields.set(key, (merged = new Map()));
      for (const [name, value] of entity.fields) merged.set(name, { value, tag: `${overlay.seq}.${overlay.rev}` });
    }
  }
  return { fields, entities };
}

function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && equal((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

const entityOf = (object: Record<string, unknown>, typenames: ReadonlyMap<string, readonly string[]>): string | undefined => {
  const typename = object.__typename;
  if (typeof typename !== 'string') return undefined;
  const keys = typenames.get(typename);
  if (!keys) return undefined;
  const values = keys.map((name) => object[name]);
  return values.some((value) => value === undefined || value === null) ? undefined : entityKey(typename, values);
};

/**
 * `data` with the merged overlays applied, sharing every part that does not change.
 * Only fields the data has are written, so a query never gets a field it did not
 * select. A field that points at another object of the overlay points there when the
 * data already shows that object, or when the overlay has every field the data's
 * object has (which is what the query selected there); otherwise it stays.
 * `used` collects which overlay values were applied, for memoization.
 */
function apply(data: unknown, merged: Merged, typenames: ReadonlyMap<string, readonly string[]>, used: string[]): unknown {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      let out: unknown[] = value;
      for (let index = 0; index < value.length; index++) {
        const next = visit(value[index]);
        if (next === value[index]) continue;
        if (out === value) out = value.slice();
        out[index] = next;
      }
      return out;
    }
    if (!isObject(value)) return value;
    const key = entityOf(value, typenames);
    const fields = key === undefined ? undefined : merged.fields.get(key);
    let out = value;
    for (const name of Object.keys(value)) {
      const current = value[name];
      const field = fields?.get(name);
      let next: unknown;
      if (!field) next = visit(current);
      else if (field.value instanceof Ref) next = point(field, current);
      else {
        used.push(`${key}\u0000${name}\u0000${field.tag}`);
        next = equal(field.value, current) ? current : field.value;
      }
      if (next === current) continue;
      if (out === value) out = { ...value };
      out[name] = next;
    }
    return out;
  };

  const point = (field: Field, current: unknown): unknown => {
    const target = (field.value as Ref).entity;
    if (!isObject(current)) return current;
    if (entityOf(current, typenames) === target) return visit(current);
    const built = build(target, current);
    if (built === undefined) return visit(current);
    used.push(`${target}\u0000\u0000${field.tag}`);
    return built;
  };

  /** The overlay's object `target` with exactly the fields `template` has, if the overlay has them all. */
  const build = (target: string, template: Record<string, unknown>): Record<string, unknown> | undefined => {
    const entity = merged.entities.get(target);
    if (!entity) return undefined;
    const fields = merged.fields.get(target);
    const out: Record<string, unknown> = {};
    for (const name of Object.keys(template)) {
      if (name === '__typename') out[name] = entity.typename;
      else if (Object.hasOwn(entity.keys, name)) out[name] = entity.keys[name];
      else {
        const field = fields?.get(name);
        if (!field) return undefined;
        used.push(`${target}\u0000${name}\u0000${field.tag}`);
        if (!(field.value instanceof Ref)) out[name] = field.value;
        else {
          const nested = template[name];
          if (!isObject(nested)) return undefined;
          const child = entityOf(nested, typenames) === field.value.entity ? visit(nested) : build(field.value.entity, nested);
          if (child === undefined) return undefined;
          out[name] = child;
        }
      }
    }
    return out;
  };

  return visit(data);
}

/** Whether data has any object the entities name. */
function contains(data: unknown, entities: ReadonlyMap<string, Entity>, typenames: ReadonlyMap<string, readonly string[]>): boolean {
  if (Array.isArray(data)) return data.some((item) => contains(item, entities, typenames));
  if (!isObject(data)) return false;
  const key = entityOf(data, typenames);
  if (key !== undefined && entities.has(key)) return true;
  return Object.values(data).some((value) => contains(value, entities, typenames));
}

const applicable = (store: Store, key: number, except?: Overlay, confirmedOnly = false): Overlay[] =>
  store.overlays.filter((overlay) => overlay !== except && (overlay.confirmed ? overlay.held.has(key) : !confirmedOnly));

const patchWith = (store: Store, data: unknown, overlays: readonly Overlay[]): unknown =>
  overlays.length ? apply(data, merge(overlays), store.typenames, []) : data;

interface Memo {
  version: number;
  key: number;
  fingerprint: string;
  value: unknown;
}
const memos = new WeakMap<object, Memo>();

/**
 * The data a query key shows: its response data with the overlays that apply to it.
 * The same object as long as the same overlay values apply, so memoized components
 * and effect dependencies do not churn; `data` itself when none does.
 */
export function patch(client: Client, key: number, data: unknown): unknown {
  const store = stores.get(client);
  if (!store?.overlays.length || typeof data !== 'object' || data === null) return data;
  const memo = memos.get(data);
  if (memo && memo.version === store.version && memo.key === key) return memo.value;
  const overlays = applicable(store, key);
  const used: string[] = [];
  const value = overlays.length ? apply(data, merge(overlays), store.typenames, used) : data;
  const fingerprint = used.join('\u0001');
  if (memo && memo.key === key && memo.fingerprint === fingerprint) {
    memo.version = store.version;
    return memo.value;
  }
  memos.set(data, { version: store.version, key, fingerprint, value });
  return value;
}

/** How many overlays a client has: pending ones, and confirmed ones some query still shows. For tests. */
export function overlayCount(client: Client): number {
  return stores.get(client)?.overlays.length ?? 0;
}

// ---------------------------------------------------------------------------
// Views and requests
// ---------------------------------------------------------------------------

/** Registers a mounted view; returns what unregisters it. */
export function watch(client: Client, view: View): () => void {
  const store = storeOf(client);
  store.views.add(view);
  return () => {
    store.views.delete(view);
    // A view that goes away and comes straight back (a remount) keeps its overlays.
    if (store.overlays.length) setTimeout(() => sweep(store), 0);
  };
}

const keyState = (store: Store, key: number): KeyState => {
  let state = store.keys.get(key);
  if (!state) store.keys.set(key, (state = { pending: new Set(), unknown: false, answer: -1 }));
  return state;
};

/** The policies that send a request to the network whatever the cache has. */
const NETWORK = new Set(['network-only', 'cache-and-network']);

/**
 * Starts stamping query operations and numbering them as they reach the exchanges.
 * The client's two entry points for operations are wrapped while overlays exist and
 * restored after; the exchanges see the same operations with one more context field.
 */
function activate(store: Store): void {
  if (store.stop) return;
  const { client } = store;
  // What may still be on its way from before: the views know whether they are waiting.
  for (const view of store.views) {
    for (const [key] of view.shown()) if (view.loading(key)) keyState(store, key).unknown = true;
  }
  const stamp = (operation: Operation): Operation =>
    operation.kind === 'query' ? makeOperation(operation.kind, operation, { nogqlStamp: { at: -1 } satisfies Stamp }) : operation;
  const execute = client.executeRequestOperation;
  const reexecute = client.reexecuteOperation;
  const stamped = {
    executeRequestOperation: ((operation: Operation) => execute.call(client, stamp(operation))) as Client['executeRequestOperation'],
    reexecuteOperation: (operation: Operation) => reexecute.call(client, stamp(operation)),
  };
  Object.assign(client, stamped);

  let talkback: ((signal: number) => void) | undefined;
  let ended = false;
  const source = client.operations$ as unknown as (sink: (signal: 0 | { tag: 0 | 1; 0: unknown }) => void) => void;
  source((signal) => {
    if (signal === 0) ended = true;
    else if (signal.tag === 0) (talkback = signal[0] as (signal: number) => void)(0);
    else if (!ended) {
      const operation = signal[0] as Operation;
      const at = operation.kind === 'query' ? (operation.context.nogqlStamp as Stamp | undefined) : undefined;
      if (at) {
        at.at = ++store.clock;
        if (NETWORK.has(operation.context.requestPolicy)) keyState(store, operation.key).pending.add(at.at);
        store.reexecuting.delete(operation.key);
      }
      talkback?.(0);
    }
  });
  store.stop = () => {
    if (client.executeRequestOperation === stamped.executeRequestOperation) client.executeRequestOperation = execute;
    if (client.reexecuteOperation === stamped.reexecuteOperation) client.reexecuteOperation = reexecute;
    if (!ended) {
      ended = true;
      talkback?.(1);
    }
  };
}

function deactivate(store: Store): void {
  store.stop?.();
  store.stop = undefined;
  store.keys = new Map();
  store.reexecuting.clear();
}

/** What a view received for a key: a result of urql's (only `stale`, `error`, `data` and the operation matter). */
export interface Received {
  data?: unknown;
  error?: unknown;
  stale?: boolean | undefined;
  operation?: Operation | undefined;
}

/**
 * A view received a result (not every one: a render can skip some). The result's
 * stamp says which request it answers; confirmed overlays the key holds are reviewed.
 */
export function received(client: Client, key: number, result: Received): void {
  const store = stores.get(client);
  if (!store?.overlays.length || result.stale) return;
  const stamp = result.operation?.context.nogqlStamp as Stamp | undefined;
  // A cache answers some requests while they are being sent, before they are numbered.
  if (stamp && stamp.at < 0) return void queueMicrotask(() => received(client, key, result));
  const state = keyState(store, key);
  const at = stamp ? stamp.at : -1;
  state.pending.delete(at);
  if (!stamp) state.unknown = false;
  // urql drops a request for a key that is in flight already: one asked for again may
  // have been swallowed by the request that answered now, and is asked for once more.
  store.reexecuting.delete(key);
  // A failed request keeps the overlays: a value the server confirmed beats an older one.
  if (result.error || result.data == null) return;
  state.answer = at;
  for (const overlay of store.overlays) {
    if (overlay.confirmed && overlay.held.has(key) && at > overlay.settled) overlay.later.set(key, (overlay.later.get(key) ?? 0) + 1);
  }
  review(store, key, result.data);
}

/**
 * Decides, for each confirmed overlay a key holds, whether the data the key shows now
 * lets it go: data from a request sent after the mutation settled (rule 2), or data
 * that agrees with it (rule 1), as long as no request from before is still on its way
 * to overwrite it. Data from before that disagrees, with nothing newer on its way,
 * asks for the key again: that covers a fetch that swallowed the cache's refetch, and
 * a query the cache did not refetch (rule 4: it may have no subscription yet, or no
 * cache that knows the mutation's types), at the cost of one request.
 */
function review(store: Store, key: number, data: unknown): void {
  const state = keyState(store, key);
  let changed = false;
  for (const overlay of [...store.overlays].reverse()) {
    if (!overlay.confirmed || !overlay.held.has(key)) continue;
    const before = state.unknown || [...state.pending].some((at) => at <= overlay.settled);
    // A request from before that is never seen answering (its result came in the same
    // render as another) holds an overlay only until a second answer from after.
    if (before && (overlay.later.get(key) ?? 0) < 2) continue;
    const coming = [...state.pending].some((at) => at > overlay.settled);
    if (state.answer > overlay.settled || agrees(store, overlay, key, data)) {
      overlay.held.delete(key);
      overlay.later.delete(key);
      changed = true;
    } else if (!coming && !store.reexecuting.has(key)) {
      // Ask again, and keep the overlay until that is in.
      store.reexecuting.add(key);
      setTimeout(() => reexecute(store, key), 0);
    }
  }
  if (changed) update(store);
}

function reexecute(store: Store, key: number): void {
  if (!store.reexecuting.has(key)) return;
  for (const view of store.views) {
    for (const [shown] of view.shown()) {
      if (shown === key) return view.reexecute(key);
    }
  }
  store.reexecuting.delete(key);
}

/**
 * Whether dropping a confirmed overlay from a key changes nothing: the key shows the
 * same without it, and would show the same if the mutations still running failed.
 */
function agrees(store: Store, overlay: Overlay, key: number, data: unknown): boolean {
  const others = applicable(store, key, overlay);
  if (!equal(patchWith(store, data, [...others, overlay].sort(bySeq)), patchWith(store, data, others))) return false;
  const confirmed = applicable(store, key, overlay, true);
  return equal(patchWith(store, data, [...confirmed, overlay].sort(bySeq)), patchWith(store, data, confirmed));
}

const bySeq = (a: Overlay, b: Overlay) => a.seq - b.seq;

/** Rule 3, and cleanup: keys no view shows are released; overlays that hold no key are dropped. */
function sweep(store: Store): void {
  const live = new Set<number>();
  for (const view of store.views) for (const [key] of view.shown()) live.add(key);
  let changed = false;
  for (const overlay of store.overlays) {
    if (!overlay.confirmed) continue;
    for (const key of overlay.held) {
      if (!live.has(key)) {
        overlay.held.delete(key);
        changed = true;
      }
    }
  }
  if (changed) update(store);
  else prune(store);
}

/** Drops confirmed overlays that no key holds any more. */
function prune(store: Store): boolean {
  const kept = store.overlays.filter((overlay) => !overlay.confirmed || overlay.held.size);
  if (kept.length === store.overlays.length) return false;
  store.overlays = kept;
  rebuildTypenames(store);
  if (!kept.length) deactivate(store);
  return true;
}

/** What `patch` returns may have changed: views check, after the current render or event. */
function update(store: Store): void {
  prune(store);
  store.version++;
  if (store.notifying) return;
  store.notifying = true;
  queueMicrotask(() => {
    store.notifying = false;
    for (const view of [...store.views]) view.changed();
  });
}

// ---------------------------------------------------------------------------
// The mutation's side
// ---------------------------------------------------------------------------

export interface Pending {
  confirm(value: unknown): void;
  fail(): void;
}

/** Starts an overlay for a mutation that is about to be sent. */
export function start(client: Client, artifact: OperationArtifact, shape: OptimisticShape, literal: unknown): Pending {
  const store = storeOf(client);
  const entities = new Map<string, Entity>();
  collect(literal, literal, shape, entities);
  const overlay: Overlay = {
    seq: ++sequence,
    rev: 0,
    name: artifact.name,
    shape,
    literal,
    entities,
    confirmed: false,
    settled: 0,
    held: new Set(),
    later: new Map(),
  };
  activate(store);
  store.overlays.push(overlay);
  rebuildTypenames(store);
  if (process.env.NODE_ENV !== 'production') warnUnmatched(store, overlay);
  update(store);
  let done = false;
  return {
    confirm(value) {
      if (done) return;
      done = true;
      confirm(store, overlay, value);
    },
    fail() {
      if (done) return;
      done = true;
      store.overlays = store.overlays.filter((candidate) => candidate !== overlay);
      rebuildTypenames(store);
      if (!store.overlays.length) deactivate(store);
      update(store);
    },
  };
}

/**
 * The mutation's result came out of the exchanges (the cache has seen it; refetches it
 * causes are sent after this). The overlay takes the server's values and holds every
 * key whose data does not agree with them yet.
 */
function confirm(store: Store, overlay: Overlay, value: unknown): void {
  overlay.settled = store.clock;
  const entities = new Map<string, Entity>();
  collect(overlay.literal, value, overlay.shape, entities);
  overlay.entities = entities;
  overlay.rev++;
  overlay.confirmed = true;
  rebuildTypenames(store);
  const shown = new Map<number, unknown>();
  for (const view of store.views) for (const [key, data] of view.shown()) shown.set(key, data);
  for (const [key, data] of shown) {
    // As pending, the overlay applied to the key; whether it still has to, is the question.
    overlay.held.add(key);
    if (agrees(store, overlay, key, data)) overlay.held.delete(key);
  }
  update(store);
  // Refetches the cache asks for go out in a microtask; after them, a key with nothing
  // on its way would not get newer data (rule 4).
  setTimeout(() => {
    if (!store.overlays.includes(overlay)) return;
    for (const key of [...overlay.held]) {
      let data = shown.get(key);
      for (const view of store.views) for (const [candidate, now] of view.shown()) if (candidate === key) data = now;
      review(store, key, data);
    }
  }, 0);
}

function warnUnmatched(store: Store, overlay: Overlay): void {
  if (!overlay.entities.size) {
    console.warn(
      `nogql: the optimistic value of ${overlay.name} names no object: each object in it needs its key fields ` +
        '(and __typename when the field returns an interface or union), with values that are not null.',
    );
    return;
  }
  for (const view of store.views) {
    for (const [, data] of view.shown()) if (contains(data, overlay.entities, store.typenames)) return;
  }
  const names = [...overlay.entities.values()].map((entity) => `${entity.typename} ${JSON.stringify(entity.keys)}`).join(', ');
  console.warn(
    `nogql: the optimistic value of ${overlay.name} matched nothing on screen (${names}). Optimistic values change objects ` +
      'that mounted queries show, found by their key fields; an object being created has no id yet, and lists refresh ' +
      'when the mutation returns.',
  );
}
