/**
 * A function can change an argument between the start of a query and a read. Its
 * module finds those writes in the body. Here we combine them across recursive calls
 * without needing the checker or holding onto syntax trees.
 */
import type { PropertyNames } from '../checker/facts.ts';
import { currentFrame, replay, type ReadFrame } from '../checker/text-reads.ts';

/**
 * What a function writes, as its callers see it: the property names it writes on objects
 * it did not make itself, and which object each is, as far as a caller can tell (see
 * `ModuleAnalysis.fieldWrites`). Computed in the function's own module.
 */
export interface FieldWrites {
  readonly writes: readonly FieldWrite[];
  /** Parameters (and paths into them) the function calls before it returns: callbacks it runs right away. */
  readonly callsNow: readonly { readonly index: number; readonly path: readonly string[] }[];
  /**
   * The functions it is handed that it calls, now or later, and with what (see `HandedRun`):
   * what such a function writes under its parameters lands on what the caller passed.
   */
  readonly runs?: readonly HandedRun[];
  /** Functions still being summarized whose unfinished summary this one used: it is not kept. */
  readonly pending?: ReadonlySet<string>;
}

/**
 * A call a function makes of a function it is handed: parameter `index` (at `path` in
 * it, `options.cb`), called with `args` by position. Each argument is under a parameter
 * of the function, or a module-level binding, or undefined: an object its callers cannot
 * name (one it makes, or one it cannot tell). A function it hands on to a project
 * function or an array method that calls it counts, with what those call it with.
 */
export interface HandedRun {
  readonly index: number;
  readonly path: readonly string[];
  readonly args: readonly (HandedArg | undefined)[];
  /** May run after the function returns: inside a function it makes, after it first suspends, in a generator. */
  readonly later?: true;
  /** A function anywhere below `path`, past the depth a ring's summary keeps (see `RING_DEPTH`): one the compiler cannot follow. */
  readonly deep?: true;
}

/** `deep`: anything below `path`, past the depth a ring's summary keeps (see `RING_DEPTH`). */
export type HandedArg =
  | { readonly param: number; readonly path: readonly string[]; readonly deep?: true }
  | { readonly binding: string; readonly path: readonly string[]; readonly deep?: true };

export interface FieldWrite {
  readonly names: PropertyNames;
  /**
   * The object written: under a parameter (`rest`: any argument from `param` on), under
   * `this`, or undefined for an object the caller cannot name. `'*'` in a path is an
   * element or property the function does not name.
   */
  readonly target?:
    | { readonly param: number; readonly path: readonly string[]; readonly rest?: true }
    | { readonly self: readonly string[] }
    | { readonly binding: string; readonly path: readonly string[] };
  /** May happen after the function returns: in a function it makes, after it first suspends, or in a generator. */
  readonly later?: true;
  /** The write as written, with where it is (`o.n++` at writes.ts:26), for messages. */
  readonly text: string;
  /** Assumed while the function's own summary is computed (recursion), not seen. */
  readonly assumed?: true;
}

export const ANY_NAMES: PropertyNames = { names: new Set(), any: true };

export function unionNames(a: PropertyNames, b: PropertyNames): PropertyNames {
  const index = !!a.index || !!b.index;
  const any = !!a.any || !!b.any;
  return { names: new Set([...a.names, ...b.names]), ...(index ? { index } : {}), ...(any ? { any } : {}) };
}

/** Adds a write to `merged`: one to the same object, at the same time, adds its names. */
export function mergeWrite(merged: Map<string, FieldWrite>, write: FieldWrite): void {
  const id = JSON.stringify([write.target ?? null, !!write.later, !!write.assumed]);
  const before = merged.get(id);
  merged.set(id, before ? { ...before, names: unionNames(before.names, write.names) } : write);
}

/** In `walk(box.child)` each round adds another path segment. A deeper write may change anything below this depth. */
const RING_DEPTH = 4;
/** If the rounds still find new writes, count all parameters and `this` as written. */
const RING_ROUNDS = 32;

interface WriteRound {
  readonly writes: readonly FieldWrite[];
  readonly runs: readonly HandedRun[];
}

/** The three questions about a function that need its syntax tree. */
interface WriteSource {
  /** A fresh set of unfinished summaries used by each scan, including through callees. */
  scan(): WriteRound & { pending: Set<string> };
  /** Evaluated once, after the writes settle. */
  callsNow(): FieldWrites['callsNow'];
  /** Any property of every parameter and `this`. Only a provisional assumption may be ignored when checking an argument. */
  unknownWrites(kind: 'assumed' | 'closed'): FieldWrite[];
}

/**
 * Shared by all modules of one compiler. A recursive call sees the previous round's
 * writes. Provisional summaries can be reused within that round, so two calls into
 * the same cycle need not walk every path through it. Only the module that made a
 * finished summary caches it, so dropping the module drops its answers too.
 */
export class FieldWriteCycles {
  /** Functions on the stack, with the last round of each (undefined on the first pass). */
  private readonly active = new Map<string, WriteRound | undefined>();
  private readonly provisional = new Map<string, FieldWrites>();
  /** The frame each function's summary was begun under: a module that takes a summary another made owes what that frame owes. */
  private readonly makers = new Map<string, ReadFrame | undefined>();

  /** Records that the running frame took a summary the frame that began it made (see text-reads.ts). */
  private owe(key: string): void {
    const maker = this.makers.get(key);
    if (maker && maker !== currentFrame()) replay(maker);
  }

  summarize(key: string, source: WriteSource): FieldWrites {
    const known = this.provisional.get(key);
    // An assumption about a function that has since finished would hide its actual writes.
    if (known?.pending && [...known.pending].every((pending) => this.active.has(pending))) {
      this.owe(key);
      return known;
    }
    if (this.active.has(key)) {
      this.owe(key);
      const previous = this.active.get(key);
      const writes = source.unknownWrites('assumed');
      for (const write of previous?.writes ?? []) if (!write.assumed) writes.push(write);
      return { writes, callsNow: [], ...(previous?.runs.length ? { runs: previous.runs } : {}), pending: new Set([key]) };
    }

    this.active.set(key, undefined);
    this.makers.set(key, currentFrame());
    try {
      for (let round = 0; ; round++) {
        const scan = source.scan();
        const { pending } = scan;
        let summary: WriteRound = scan;
        // A function that reached itself can settle its own pending dependency here.
        if (pending.delete(key)) {
          const before = this.active.get(key);
          const close = round >= RING_ROUNDS;
          summary = ringRound(scan, before, close ? source.unknownWrites('closed') : []);
          if (!close && (!before || !sameRound(before, summary))) {
            this.active.set(key, summary);
            // Callees that used the previous round must see the new one on the next pass.
            for (const [other, result] of this.provisional) if (result.pending?.has(key)) this.provisional.delete(other);
            continue;
          }
        }
        const { writes, runs } = summary;
        const out: FieldWrites = { writes, callsNow: source.callsNow(), ...(runs.length ? { runs } : {}), ...(pending.size ? { pending } : {}) };
        if (pending.size) this.provisional.set(key, out);
        return out;
      }
    } finally {
      this.active.delete(key);
      if (!this.active.size) {
        this.provisional.clear();
        this.makers.clear();
      }
    }
  }
}

/**
 * Combine a scan with previous rounds. Keep the common prefix of deep paths and
 * widen what lies under it, including callbacks and objects passed to them.
 * At the round limit, `close` adds writes that callers must count.
 */
function ringRound({ writes, runs }: WriteRound, before: WriteRound | undefined, close: readonly FieldWrite[]): WriteRound {
  const merged = new Map<string, FieldWrite>();
  const cap = (write: FieldWrite): FieldWrite => {
    const target = write.target;
    if (!target) return write;
    const path = 'self' in target ? target.self : target.path;
    if (path.length <= RING_DEPTH) return write;
    const capped = path.slice(0, RING_DEPTH);
    return { ...write, names: ANY_NAMES, target: 'self' in target ? { self: capped } : { ...target, path: capped } };
  };
  for (const write of [...(before?.writes ?? []), ...writes]) mergeWrite(merged, cap(write));
  for (const write of close) mergeWrite(merged, write);
  const capArg = (arg: HandedArg | undefined): HandedArg | undefined =>
    arg && arg.path.length > RING_DEPTH ? { ...arg, path: arg.path.slice(0, RING_DEPTH), deep: true } : arg;
  const found = new Map<string, HandedRun>();
  for (const run of [...(before?.runs ?? []), ...runs]) {
    const deep = run.path.length > RING_DEPTH;
    const capped: HandedRun = { ...run, path: deep ? run.path.slice(0, RING_DEPTH) : run.path, args: run.args.map(capArg), ...(deep ? { deep: true as const } : {}) };
    found.set(JSON.stringify(capped), capped);
  }
  return { writes: [...merged.values()], runs: [...found.values()] };
}

/** The order and diagnostic text of writes can change without changing what callers see. */
function sameRound(a: WriteRound, b: WriteRound): boolean {
  const shape = (summary: WriteRound) => JSON.stringify([
    summary.writes.map((write) => JSON.stringify([write.target ?? null, !!write.later, !!write.assumed, [...write.names.names].sort(), !!write.names.index, !!write.names.any])).sort(),
    summary.runs.map((run) => JSON.stringify(run)).sort(),
  ]);
  return shape(a) === shape(b);
}
