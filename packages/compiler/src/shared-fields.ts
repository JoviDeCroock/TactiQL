import { walkSelectionSets, type SelectionSet } from './ir.ts';
import type { ModuleAnalysis } from './analyze.ts';

type Fields = Map<string, Set<string>>;
const EMPTY: readonly string[] = Object.freeze([]);

function fieldsReadBy(analysis: ModuleAnalysis | undefined): Fields {
  const fields: Fields = new Map();
  const record = (set: SelectionSet) => {
    for (const field of set.fields.values()) {
      if (field.args.length || field.name.startsWith('__')) continue;
      let names = fields.get(set.type);
      if (!names) fields.set(set.type, (names = new Set()));
      names.add(field.name);
    }
  };
  if (analysis) {
    for (const fragment of analysis.fragments.values()) walkSelectionSets(fragment.set, record);
    for (const operation of analysis.operations) if (operation.operation === 'query') walkSelectionSets(operation.set, record);
  }
  return fields;
}

/** The argumentless fields selected by queries and fragments. Only names cross checker snapshots. */
export class SharedFields {
  private contributors = new Map<string, Fields>();
  private counts = new Map<string, Map<string, number>>();
  private sorted = new Map<string, readonly string[]>();
  /** Undefined before the first full scan. Several edits may arrive before another mutation needs the index. */
  private dirty: Set<string> | undefined;

  get initialized(): boolean {
    return this.dirty !== undefined;
  }

  invalidate(files?: ReadonlySet<string>): void {
    if (!files) {
      this.dirty = undefined;
      this.contributors.clear();
      this.counts.clear();
      this.sorted.clear();
    } else {
      for (const file of files) if (this.contributors.has(file)) this.dirty?.add(file);
    }
  }

  fieldsOf(type: string, sources: () => readonly string[], analyze: (file: string) => ModuleAnalysis | undefined): readonly string[] {
    const dirty = this.dirty ??= new Set(sources());
    for (const file of dirty) {
      this.replace(file, fieldsReadBy(analyze(file)));
      dirty.delete(file);
    }
    const counts = this.counts.get(type);
    if (!counts) return EMPTY;
    let names = this.sorted.get(type);
    if (!names) this.sorted.set(type, (names = Object.freeze([...counts.keys()].sort())));
    return names;
  }

  private replace(file: string, next: Fields): void {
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
        if (!count) this.sorted.delete(type);
      }
    }
    this.contributors.set(file, next);
  }
}
