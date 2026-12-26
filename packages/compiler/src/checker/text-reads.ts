/**
 * Which files' text an analysis or a link read, recorded where a node of a file can come into
 * the compiler at all, so that nothing a site forgets to say is missing:
 *
 * - the checker API's two ways to a node: `NodeHandle.resolve()` (a symbol's declarations, a
 *   signature's declaration, references) and `Program.getSourceFile` / `getSourceFileByPath`,
 *   wrapped once for every program (`watchTextReads`);
 * - a call into another module's analysis or a link (`frameMethods`, `within`): the caller owes
 *   what that frame owes (`entered`);
 * - a function an analysis made, run later by someone else (`framed`, the `Lazy` type);
 * - a per-snapshot cache of the compiler that hands out what it computed once (`ReadingCache`):
 *   each hit replays the files its computation read.
 *
 * A read is recorded in the innermost frame (`within`); each frame records the frames it entered,
 * and owes what they owe, so a read counts for every frame on the stack through `entered`: a
 * module that asked another module something owes what that module read to answer. A read with
 * no frame at all goes to the compiler's unattributed files (`unattributedReads`).
 */
import type { Ast, Sync } from './backend.ts';

/** What a running analysis or link owes: the files other than its own whose text it read, and the frames it entered. */
export interface ReadFrame {
  /** Names the frame in another frame's `entered` (an analysis: its module; a link: `link:` and its module); empty for none. */
  readonly id: string;
  /** Its module: reads of its own text are not recorded. */
  readonly file: string;
  readonly texts: Set<string>;
  /** The frames it called into: it owes what they owe. */
  readonly entered: Set<string>;
  /** A frame the frames below do not enter: what it computes is recorded otherwise (see `CallerIndex`). */
  readonly barrier?: boolean | undefined;
  /** The API client of the reads it recorded: where its reads go when what it computed is used with no frame running. */
  client?: object | undefined;
}

const frames: ReadFrame[] = [];
/** The innermost frame: where a read is recorded. */
let top: ReadFrame | undefined;

/** Reads with no frame, by the API client that made them: a compiler's own `unattributedReads`. */
const strays = new WeakMap<object, Map<string, number>>();
/** Where each unattributed read came from (`TACTIQL_TRACE_READS=1`): a short stack, by file. */
const traced = new WeakMap<Map<string, number>, Map<string, Map<string, number>>>();
const tracing = !!process.env.TACTIQL_TRACE_READS;

/** Records that the running frames read a file's text. */
export function readText(file: string, client?: object): void {
  if (!top) {
    const stray = client && strays.get(client);
    if (!stray) return;
    stray.set(file, (stray.get(file) ?? 0) + 1);
    if (tracing) {
      let sites = traced.get(stray);
      if (!sites) traced.set(stray, (sites = new Map()));
      let byFile = sites.get(file);
      if (!byFile) sites.set(file, (byFile = new Map()));
      const site = (new Error().stack ?? '').split('\n').slice(3, 9).map((line) => line.trim().replace(/^at /, '').replace(/\(.*\/(src|dist)\//, '(')).join(' < ');
      byFile.set(site, (byFile.get(site) ?? 0) + 1);
    }
    return;
  }
  if (client) top.client ??= client;
  if (top.file !== file) top.texts.add(file);
}

/**
 * An `entered` id for what read every file of the project and keeps it (the server graph): a frame
 * that entered it owes every file.
 */
export const WHOLE_PROJECT = '*';

/** Records that the running frame entered a frame (ran its code, or took what it computed). */
export function entered(id: string): void {
  if (top && top.id !== id) top.entered.add(id);
}

/** Runs `run` with `frame` on the stack; the frames below it enter it. */
export function within<T>(frame: ReadFrame, run: () => T): T {
  if (top && frame.id && !frame.barrier) entered(frame.id);
  frames.push(frame);
  top = frame;
  try {
    return run();
  } finally {
    frames.pop();
    top = frames[frames.length - 1];
  }
}

/**
 * A frame that owes what runs in it to no frame around it (`barrier`), made anew for each run. Never keep one in a
 * module: a frame keeps the checker client of its first read (`client`, which `readText` sets once), so one shared by
 * every compiler of a process kept the first compiler, with its whole snapshot, for as long as the process ran, and
 * handed that client the stray reads of every later one.
 */
export function ownFrame(): ReadFrame {
  return { id: '', file: '', texts: new Set(), entered: new Set(), barrier: true };
}

/** The frame running now, if any. */
export function currentFrame(): ReadFrame | undefined {
  return top;
}

/**
 * Registers the files read with no frame for one API client (one compiler's checker), and returns
 * them: an edit of one of them drops every kept result.
 */
export function unattributedReads(client: object): Map<string, number> {
  let stray = strays.get(client);
  if (!stray) strays.set(client, (stray = new Map()));
  return stray;
}

/** Where the unattributed reads of a client came from, when `TACTIQL_TRACE_READS` is set. */
export function unattributedSites(client: object): ReadonlyMap<string, ReadonlyMap<string, number>> {
  const stray = strays.get(client);
  return (stray && traced.get(stray)) ?? new Map();
}

declare const lazyBrand: unique symbol;
/** A function an analysis made for someone else to run later: made by `framed` only. */
export type Lazy<T> = (() => T) & { readonly [lazyBrand]: true };

/**
 * A function to run later under the frame running now: what it reads is owed by the frame that
 * made it, and by the one that runs it, which enters that frame.
 */
export function framed<T>(run: () => T): Lazy<T> {
  const made = top;
  if (!made) return run as Lazy<T>;
  return (() => within(made, run)) as Lazy<T>;
}

/**
 * Calls of these methods and getters of a class's instances run under the instance's frame
 * (`frameOf`): the class's ways in from outside. Each is wrapped where the instance finds it.
 */
export function frameMethods(cls: abstract new (...args: never[]) => object, names: readonly string[], frameOf: (self: object) => ReadFrame | undefined): void {
  for (const name of names) {
    let proto: object | null = cls.prototype;
    while (proto && !Object.prototype.hasOwnProperty.call(proto, name)) proto = Object.getPrototypeOf(proto);
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (!proto || !descriptor || (typeof descriptor.value !== 'function' && !descriptor.get)) throw new Error(`tactiql: ${cls.name}.${name} is not a method or a getter`);
    if (typeof descriptor.value === 'function') Object.defineProperty(proto, name, { ...descriptor, value: inFrame(descriptor.value, frameOf) });
    else Object.defineProperty(proto, name, { ...descriptor, get: inFrame(descriptor.get!, frameOf) });
  }
}

function inFrame(method: (...args: unknown[]) => unknown, frameOf: (self: object) => ReadFrame | undefined) {
  return function (this: object) {
    const frame = frameOf(this);
    if (!frame || frame === top) return method.apply(this, arguments as unknown as unknown[]);
    const args = arguments as unknown as unknown[];
    return within(frame, () => method.apply(this, args));
  };
}

/** Records that the running frames owe what a frame owes now: its reads, and what it entered. */
export function replay(frame: { readonly id: string; readonly texts: Iterable<string>; readonly entered: Iterable<string>; readonly client?: object | undefined }): void {
  // With no frame running, the reads are unattributed (of the client that made them).
  if (!top) {
    if (frame.client) for (const file of frame.texts) readText(file, frame.client);
    return;
  }
  if (frame.id) entered(frame.id);
  for (const file of frame.texts) readText(file, frame.client);
  for (const id of frame.entered) entered(id);
}

type Entry<V> = { readonly value: V; readonly texts: ReadonlySet<string>; readonly entered: ReadonlySet<string>; readonly client?: object | undefined };

/** A per-snapshot cache whose hits replay what the computation of the entry read and entered. */
export class ReadingCache<K, V> {
  private readonly entries = new Map<K, Entry<V>>();

  /**
   * The entry, computed on a miss; either way the running frames owe what computing it owed.
   * `pending` is what a call for the same key gets while the entry is computed (a cycle).
   */
  get(key: K, compute: () => V, pending?: { readonly value: V }): V {
    let entry = this.entries.get(key);
    if (!entry) {
      const capture: ReadFrame = { id: '', file: '', texts: new Set<string>(), entered: new Set<string>() };
      const provisional = pending && { value: pending.value, texts: capture.texts, entered: capture.entered };
      if (provisional) this.entries.set(key, provisional);
      try {
        const value = within(capture, compute);
        entry = { value, texts: capture.texts, entered: capture.entered, client: capture.client };
        this.entries.set(key, entry);
      } catch (error) {
        // Nothing is kept of a computation that threw; the frame asking owes what it read before it did.
        if (provisional && this.entries.get(key) === provisional) this.entries.delete(key);
        throw error;
      } finally {
        // The frame asking owes what computing the entry read, as each frame that finds it later does.
        replay(capture);
      }
    } else {
      replay({ id: '', texts: entry.texts, entered: entry.entered, client: entry.client });
    }
    return entry.value;
  }

  /** The entry when there is one, replayed; undefined without computing. */
  peek(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (entry) replay({ id: '', texts: entry.texts, entered: entry.entered, client: entry.client });
    return entry?.value;
  }

  has(key: K): boolean {
    return this.entries.has(key);
  }

  delete(key: K): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * A `ReadingCache` whose computations may ask for one another, or for themselves (`window.track = window.track || f`).
 * What asks for an entry that is being computed gets what `pending` makes, as nothing it finds is left out: the one
 * being computed goes on to collect it. An entry computed from such an answer lacks what the other still finds, so it is
 * `partial`: used again only until the one it waits for is done, and then computed anew.
 */
export class CyclicCache<K, V> {
  private readonly done = new ReadingCache<K, V>();
  private readonly partial = new ReadingCache<K, V>();
  /** For each partial entry, the place in `running` of the outermost entry it waits for. */
  private readonly waits = new Map<K, number>();
  private readonly running: K[] = [];
  /** The outermost entry that what runs now has asked for before it was done. */
  private waited = Infinity;

  private readonly pending: () => V;

  constructor(pending: () => V) {
    this.pending = pending;
  }

  get(key: K, compute: () => V): { readonly value: V; readonly partial: boolean } {
    if (this.done.has(key)) return { value: this.done.get(key, compute), partial: false };
    const at = this.running.indexOf(key);
    if (at >= 0 || this.partial.has(key)) {
      this.waited = Math.min(this.waited, at >= 0 ? at : this.waits.get(key)!);
      return { value: at >= 0 ? this.pending() : this.partial.get(key, compute), partial: true };
    }
    const before = this.waited;
    const index = this.running.length;
    this.waited = Infinity;
    this.running.push(key);
    let value: V;
    try {
      value = this.partial.get(key, compute);
    } catch (error) {
      this.settle(index);
      this.waited = before;
      throw error;
    } finally {
      this.running.pop();
    }
    const waited = this.waited;
    this.waited = Math.min(before, waited < index ? waited : Infinity);
    if (waited < index) {
      this.waits.set(key, waited);
      return { value, partial: true };
    }
    this.done.get(key, () => this.partial.get(key, compute));
    this.partial.delete(key);
    this.settle(index);
    return { value, partial: false };
  }

  has(key: K): boolean {
    return this.done.has(key);
  }

  clear(): void {
    this.done.clear();
    this.partial.clear();
    this.waits.clear();
  }

  /** Forgets the partial entries that waited for the entry at `index`. */
  private settle(index: number): void {
    for (const [key, waited] of this.waits) {
      if (waited < index) continue;
      this.waits.delete(key);
      this.partial.delete(key);
    }
  }
}

const watched = new WeakSet<object>();

/**
 * Fails unless the checker API module is watched (`watchTextReads`) before a compiler makes its API:
 * a program or node handed out before, or a method taken from one, would read with no record.
 */
export function assertWatched(sync: typeof Sync): void {
  const api = sync as unknown as { Program?: { prototype: object } };
  if (!api.Program || !watched.has(api.Program.prototype)) throw new Error('tactiql: the checker API is not watched for text reads: load it with loadBackend, which calls watchTextReads before any program exists');
}

/**
 * Wraps the checker API's ways to a node once per API module: every node and source file it hands
 * out is a read of its file's text by the frames running.
 */
export function watchTextReads(sync: typeof Sync): void {
  const api = sync as unknown as { Program?: { prototype: object }; NodeHandle?: { prototype: object } };
  if (!api.Program || !api.NodeHandle || watched.has(api.Program.prototype)) return;
  watched.add(api.Program.prototype);
  // One string per source file: its name is decoded again on each read, and a set hashes a new string again.
  const names = new WeakMap<object, string>();
  const fileOf = (result: unknown) => {
    const source = (result as Ast.Node | undefined)?.getSourceFile?.();
    if (!source) return undefined;
    let name = names.get(source);
    if (name === undefined) names.set(source, (name = source.fileName));
    return name;
  };
  const clientOf = (owner: object) => {
    const o = owner as { client?: object; canonicalProject?: { client?: object; program?: { client?: object } }; fileOwner?: { api?: { client?: object } } };
    return o.client ?? o.canonicalProject?.client ?? o.canonicalProject?.program?.client ?? o.fileOwner?.api?.client;
  };
  for (const [proto, name] of [[api.Program.prototype, 'getSourceFile'], [api.Program.prototype, 'getSourceFileByPath'], [api.NodeHandle.prototype, 'resolve']] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor?.get) throw new Error(`tactiql: the checker API has no ${name} to watch`);
    const get = descriptor.get;
    const wrapped = new WeakMap<object, unknown>();
    Object.defineProperty(proto, name, {
      ...descriptor,
      get(this: object) {
        let method = wrapped.get(this) as ((...args: unknown[]) => unknown) | undefined;
        if (!method) {
          const original = get.call(this) as ((...args: unknown[]) => unknown) & { gen: (...args: unknown[]) => Generator<unknown, unknown, unknown> };
          const owner = this;
          const record = (result: unknown) => {
            const file = fileOf(result);
            if (file) readText(file, clientOf(owner));
            return result;
          };
          method = Object.assign((...args: unknown[]) => record(original(...args)), {
            *gen(...args: unknown[]) {
              return record(yield* original.gen(...args));
            },
          });
          wrapped.set(this, method);
          // Later reads of the property find it on the object itself.
          if (Object.isExtensible(this)) Object.defineProperty(this, name, { value: method, configurable: true, writable: true });
        }
        return method;
      },
    });
  }
}
