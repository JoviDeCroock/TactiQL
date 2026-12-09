/**
 * What the project's queries and fragments select, per module, kept across edits (see
 * `Compiler.sharedFields`). With `mutationResults: 'shared'`, a mutation's document
 * selects what any query of the project selects on the types it returns: every module
 * has a say. Asked again after each edit, that would analyze the whole project on every
 * save. Each module's say is kept instead, without checker handles (type names and field
 * names: handles belong to one snapshot of the program), with what it was computed from,
 * and dropped when one of those files changes: only those modules are analyzed again.
 */
import type { ModuleDependencies } from './compiler.ts';
import { walkSelectionSets, type SelectionSet } from './ir.ts';

/** What one module's fragments and queries select, by type: field names without arguments. */
export interface SharedContribution {
  readonly fields: ReadonlyMap<string, readonly string[]>;
  /** What the module's analysis was computed from (see `Compiler.dependencyOf`). */
  readonly depends: ModuleDependencies;
}

/** What a module's output read of the shared fields: the list it got for a type (see `ModuleDependencies.shared`). */
export interface SharedRead {
  readonly type: string;
  readonly fields: readonly string[];
}

/** The contribution of these selection sets (a module's fragments and queries). */
export function contributionOf(sets: Iterable<SelectionSet>): Map<string, readonly string[]> {
  const index = new Map<string, Set<string>>();
  const record = (set: SelectionSet) => {
    let names = index.get(set.type);
    for (const field of set.fields.values()) {
      if (field.args.length || field.name.startsWith('__')) continue;
      if (!names) index.set(set.type, (names = new Set()));
      names.add(field.name);
    }
  };
  for (const set of sets) walkSelectionSets(set, record);
  return new Map([...index].map(([type, names]) => [type, [...names].sort()]));
}

/** The per-module contributions and their union. */
export class SharedFieldsIndex {
  private readonly contributions = new Map<string, SharedContribution>();
  /** The union, for the modules of the current snapshot: dropped with any contribution. */
  private union: Map<string, Set<string>> | undefined;
  /** Contributions dropped by a change that did not touch what they were computed from (`anything`). */
  wide = 0;

  /** Whether any contribution is kept: nothing to bring up to date otherwise. */
  get size(): number {
    return this.contributions.size;
  }

  /**
   * The fields a type is selected with by the modules `files` names, a module that has
   * no contribution kept being asked for one (`contribute`: undefined when it is not a
   * module of the program).
   */
  fields(type: string, files: () => readonly string[], contribute: (file: string) => SharedContribution | undefined): readonly string[] {
    if (!this.union) {
      const union = new Map<string, Set<string>>();
      for (const file of files()) {
        let contribution = this.contributions.get(file);
        if (!contribution) {
          contribution = contribute(file);
          if (!contribution) continue;
          this.contributions.set(file, contribution);
        }
        for (const [name, fields] of contribution.fields) {
          let names = union.get(name);
          if (!names) union.set(name, (names = new Set()));
          for (const field of fields) names.add(field);
        }
      }
      this.union = union;
    }
    return [...(this.union.get(type) ?? [])].sort();
  }

  /** A new snapshot of the same files: the union is taken again (a module may be gone). */
  rebind(): void {
    this.union = undefined;
  }

  /**
   * Drops the contributions these changes can change: those of the changed modules, those
   * computed from a changed file, from the importers of a file a changed module `reached`
   * through imports (before or after the change), or from the whole project.
   */
  invalidate(changed: ReadonlySet<string>, reached: ReadonlySet<string>, writes: (names: readonly string[]) => boolean = () => true): void {
    for (const [file, { depends }] of this.contributions) {
      if (changed.has(file) || depends.files.some((each) => changed.has(each)) || depends.importersOf.some((each) => reached.has(each)) ||
        (depends.names.length && writes(depends.names))) {
        this.contributions.delete(file);
      } else if (depends.anything) {
        this.contributions.delete(file);
        this.wide++;
      }
    }
    this.union = undefined;
  }

  /** Drops every contribution: files appeared or disappeared, and any import may resolve elsewhere now. */
  clear(): void {
    this.contributions.clear();
    this.union = undefined;
  }
}
