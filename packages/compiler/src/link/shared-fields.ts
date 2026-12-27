/**
 * Fields the project's queries read on each type: what one query adds so that another finds its
 * data in the cache.
 */
import { walkSelectionSets, type Argument, type SelectionSet } from '../ir.ts';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { printArguments } from '../shared/print.ts';

/** Per type, the entries read on it: by name, and `name(args)` with arguments. */
export type Fields = Map<string, Set<string>>;
/** Per type, per `name(args)` entry: the arguments it is read with. */
type Arguments = Map<string, Map<string, readonly Argument[]>>;
const EMPTY: readonly string[] = Object.freeze([]);

export function fieldsReadBy(analysis: ModuleAnalysis | undefined): { fields: Fields; args: Arguments } {
  const fields: Fields = new Map();
  const args: Arguments = new Map();
  const record = (set: SelectionSet) => {
    for (const field of set.fields.values()) {
      if (field.name.startsWith('__')) continue;
      let names = fields.get(set.type);
      if (!names) fields.set(set.type, (names = new Set()));
      if (!field.args.length) {
        names.add(field.name);
        continue;
      }
      // A field with arguments, by how they print: what an optimistic value written for every set of them selects.
      const entry = `${field.name}${printArguments(field.args)}`;
      names.add(entry);
      let byEntry = args.get(set.type);
      if (!byEntry) args.set(set.type, (byEntry = new Map()));
      byEntry.set(entry, field.args);
    }
  };
  if (analysis) {
    for (const fragment of analysis.fragments.values()) walkSelectionSets(fragment.set, record);
    for (const operation of analysis.operations) if (operation.operation === 'query') walkSelectionSets(operation.set, record);
  }
  return { fields, args };
}

/**
 * The fields selected by queries and fragments, per type: by name without arguments, and as
 * `name(args)` with them (`reactors(first: 0)`, `reactors(first: $first)`). Only names cross
 * checker snapshots, and the arguments of each entry.
 */
export class SharedFields {
  private contributors = new Map<string, Fields>();
  private argumentsBy = new Map<string, Arguments>();
  private counts = new Map<string, Map<string, number>>();
  private sorted = new Map<string, readonly string[]>();
  private entries = new Map<string, readonly string[]>();
  /** Undefined before the first full scan. Several edits may arrive before another mutation needs the index. */
  private dirty: Set<string> | undefined;
  /** The modules analysed for the index since `takeAnalysed`. */
  private analysed = new Set<string>();

  /** Whether a module that may read others now reads what it did, told without its analysis. */
  private readonly stands: (file: string) => boolean;

  constructor(stands: (file: string) => boolean) {
    this.stands = stands;
  }

  get initialized(): boolean {
    return this.dirty !== undefined;
  }

  /** Whether it holds what any module reads, also when every module may read something else now. */
  get filled(): boolean {
    return this.contributors.size > 0;
  }

  /** The modules analysed for the index since this was last asked: those whose record is to be taken. */
  takeAnalysed(): ReadonlySet<string> {
    const { analysed } = this;
    this.analysed = new Set();
    return analysed;
  }

  invalidate(files?: ReadonlySet<string>): void {
    // (What each read stays: those that stand are not analysed again.)
    if (!files) this.dirty = undefined;
    else {
      // Also one that was no contributor: a change can make a module reach the schema, and those that import it.
      for (const file of files) this.dirty?.add(file);
    }
  }

  /** Whether the next question analyses any module (see `pending`). */
  get stale(): boolean {
    return this.dirty === undefined || [...this.dirty].some((file) => !this.keeps(file));
  }

  private keeps(file: string): boolean {
    return this.contributors.has(file) && this.stands(file);
  }

  /** The modules the next question analyses (every module a type of the schema can be in, before the first; those changed since, after). */
  pending(sources: () => readonly string[]): readonly string[] {
    return [...(this.dirty ?? sources())].filter((file) => !this.keeps(file));
  }

  /** The fields without arguments read on a type. */
  fieldsOf(type: string, sources: () => readonly string[], analyze: (file: string) => ModuleAnalysis | undefined): readonly string[] {
    this.refresh(sources, analyze);
    const counts = this.counts.get(type);
    if (!counts) return EMPTY;
    let names = this.sorted.get(type);
    if (!names) this.sorted.set(type, (names = Object.freeze([...counts.keys()].filter((name) => !name.includes('(')).sort())));
    return names;
  }

  /** Every field read on a type: by name, and those with arguments as `name(args)`. */
  entriesOf(type: string, sources: () => readonly string[], analyze: (file: string) => ModuleAnalysis | undefined): readonly string[] {
    this.refresh(sources, analyze);
    const counts = this.counts.get(type);
    if (!counts) return EMPTY;
    let names = this.entries.get(type);
    if (!names) this.entries.set(type, (names = Object.freeze([...counts.keys()].sort())));
    return names;
  }

  /** The arguments of a `name(args)` entry of `fieldsOf(type)`. */
  argumentsOf(type: string, entry: string, sources: () => readonly string[], analyze: (file: string) => ModuleAnalysis | undefined): readonly Argument[] | undefined {
    this.refresh(sources, analyze);
    for (const args of this.argumentsBy.values()) {
      const found = args.get(type)?.get(entry);
      if (found) return found;
    }
    return undefined;
  }

  /** What each module reads now, to compare with later: a module that reads something else is given another object. */
  readings(): ReadonlyMap<string, Fields> {
    return new Map(this.contributors);
  }

  /** The modules that select a field of this name on any type, with arguments or without. */
  modulesReading(name: string, sources: () => readonly string[], analyze: (file: string) => ModuleAnalysis | undefined): readonly string[] {
    this.refresh(sources, analyze);
    const withArguments = `${name}(`;
    return [...this.contributors].filter(([, types]) => [...types.values()].some((entries) =>
      entries.has(name) || [...entries].some((entry) => entry.startsWith(withArguments)))).map(([file]) => file);
  }

  private refresh(sources: () => readonly string[], analyze: (file: string) => ModuleAnalysis | undefined): void {
    if (!this.dirty) {
      this.dirty = new Set(sources());
      for (const file of [...this.contributors.keys()]) {
        if (this.dirty.has(file)) continue;
        this.replace(file, fieldsReadBy(undefined));
        this.contributors.delete(file);
      }
    }
    const { dirty } = this;
    for (const file of dirty) {
      if (!this.keeps(file)) {
        this.replace(file, fieldsReadBy(analyze(file)));
        this.analysed.add(file);
      }
      dirty.delete(file);
    }
  }

  private replace(file: string, read: { fields: Fields; args: Arguments }): void {
    const next = read.fields;
    const previous = this.contributors.get(file);
    if (previous) for (const [type, names] of previous) {
      const counts = this.counts.get(type)!;
      for (const name of names) {
        if (next.get(type)?.has(name)) continue;
        const count = counts.get(name)! - 1;
        if (count) counts.set(name, count);
        else {
          counts.delete(name);
          this.sorted.delete(type);
          this.entries.delete(type);
        }
      }
      if (!counts.size) this.counts.delete(type);
    }
    for (const [type, names] of next) {
      let counts = this.counts.get(type);
      if (!counts) this.counts.set(type, (counts = new Map()));
      for (const name of names) {
        if (previous?.get(type)?.has(name)) continue;
        const count = counts.get(name) ?? 0;
        counts.set(name, count + 1);
        if (!count) {
          this.sorted.delete(type);
          this.entries.delete(type);
        }
      }
    }
    this.contributors.set(file, next);
    if (read.args.size) this.argumentsBy.set(file, read.args);
    else this.argumentsBy.delete(file);
  }
}
