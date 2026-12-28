/** The snapshot of a running build, kept up to date from what a change compiled again. */
import type { LinkedOperation, ModuleDependencies } from '../../compiler/compiler-types.ts';
import type { Compiler } from '../../compiler/compiler.ts';
import type { Diagnostic } from '../../diagnostics/diagnostics.ts';
import type { Steps } from '../../shared/steps.ts';
import { fieldModules, type ReadIndex, readIndexSteps } from '../fields.ts';
import { compare, type Snapshot, type SnapshotOperation } from './format.ts';
import { appOperations, assembleSteps, memberKey, type Part, partOf, placesOf, readersOf } from './sections.ts';

/**
 * The snapshot of a running build (dev servers, watch builds), kept up to date from the
 * modules a change compiles again rather than by checking the whole project after each:
 * the sections of the operations whose modules (their own, their dependencies, their
 * fragments') changed are made again, those of the others kept, a mutation whose shared
 * fields changed (`Compiler.sharedReadsChanged`) linked again, and a mutation's lines that
 * depend on other queries made from the kept parts. The same text as `snapshotOf` of a whole
 * check (the build session's tests compare them after each edit).
 */
export class SnapshotTracker {
  private compiler: Compiler;
  /** By operation name; none until `resetSteps`, and after a change it cannot follow. */
  private parts: Map<string, Part> | undefined;
  private sections = new WeakMap<Part, SnapshotOperation>();
  constructor(compiler: Compiler) {
    this.compiler = compiler;
  }

  /**
   * From a check of the whole project; undefined (and nothing kept) when it has errors. A step finds one module's
   * reads, or makes one operation's part or section.
   */
  *resetSteps(result: { diagnostics: readonly Diagnostic[]; operations: readonly LinkedOperation[] }): Steps<Snapshot | undefined> {
    this.parts = undefined;
    if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return undefined;
    const operations = appOperations(result.operations);
    const depends = this.dependsOf();
    const reads = yield* readIndexSteps(this.compiler, this.compiler.readingModules());
    const places = placesOf(this.compiler);
    const parts = new Map<string, Part>();
    for (const operation of operations) {
      yield;
      parts.set(operation.name, { ...partOf(this.compiler, operation, reads, places, depends), readers: readersOf(this.compiler, operation, reads) });
    }
    return yield* this.snapshotSteps(parts);
  }

  /** What each module's output depends on now (see `Compiler.dependencyOf`), once per module. */
  private dependsOf(): (file: string) => ModuleDependencies {
    const known = new Map<string, ModuleDependencies>();
    return (file) => {
      let depends = known.get(file);
      if (!depends) known.set(file, (depends = this.compiler.dependencyOf(file)));
      return depends;
    };
  }

  /** Whether `updateSteps` can follow a change (a whole check made the parts, and none since failed). */
  get ready(): boolean {
    return !!this.parts;
  }

  /**
   * After the compiler took these files' changes (saved, created, deleted, and the modules
   * compiled again because of them): the snapshot, from a check of only the modules the
   * changed operations are made of. Undefined when one of them has errors: then nothing is
   * kept, and the next snapshot is from a whole check (`resetSteps`).
   *
   * A step analyses or links one module of the check, finds one module's reads, or makes one
   * operation's part or section. The parts it makes replace the tracker's once the snapshot is made: steps left
   * undone (the session drops them when a change comes) change nothing.
   */
  *updateSteps(files: Iterable<string>, reached: Iterable<string>): Steps<Snapshot | undefined> {
    const previous = this.parts;
    if (!previous) return undefined;
    const changed = new Set(files);
    if (!changed.size) return yield* this.snapshotSteps(previous);
    // The modules the change can alter by what each depended on, as a build session finds those it
    // handed out (`reached`: the modules the changed ones reach through imports, before and after).
    const near = new Set(reached);
    const touched = new Set<Part>(yield* this.readElsewhere(previous, changed));
    for (const part of previous.values()) {
      if ([...part.files].some((file) => changed.has(file)) || (!!part.depends && this.compiler.changes(part.depends, changed, near))) touched.add(part);
    }
    const stale = [...previous.values()].filter((part) => touched.has(part));
    // A subscription's event, and under `mutationResults: 'shared'` a mutation's result, select
    // what queries elsewhere do: when that changed, linked again, its reads (in modules that did
    // not change) kept.
    const relinked: Part[] = [];
    if ([...previous.values()].some((part) => !touched.has(part) && this.compiler.readsFieldIndex(part.operation))) yield* this.compiler.sharedFieldsSteps();
    for (const part of previous.values()) {
      if (touched.has(part)) continue;
      yield;
      if (this.compiler.sharedReadsChanged(part.operation)) relinked.push(part);
    }
    // An operation whose modules did not change keeps its reads, whatever brings its module into the check.
    const kept = new Map([...previous.values()].filter((part) => !touched.has(part)).map((part) => [part.operation.name, part]));
    const scope = new Set<string>();
    for (const file of [...changed, ...[...stale, ...relinked].map((part) => part.operation.file)]) {
      yield;
      if (this.compiler.analyze(file)) scope.add(file);
    }
    const result = yield* this.compiler.checkSteps([...scope]);
    if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      this.parts = undefined;
      return undefined;
    }
    // The operations of the modules checked, as they are now: they replace those the modules had.
    const fresh = appOperations(result.operations.filter((operation) => scope.has(operation.file)));
    const parts = new Map(previous);
    for (const [name, part] of parts) if (scope.has(part.operation.file) || changed.has(part.operation.file)) parts.delete(name);
    // A name another module's operation has: how the two are named is the whole project's to say.
    if (fresh.some((operation) => parts.has(operation.name))) return yield* this.resetSteps(yield* this.compiler.checkSteps());
    // A function no operation includes any longer, or that a changed module hands on: whether its reads are lost is the
    // whole project's to say too (TACTIQL1020).
    const now = [...[...parts.values()].filter((part) => !fresh.some((operation) => operation.name === part.operation.name)).map((part) => part.operation), ...fresh];
    const included = new Set(now.flatMap((operation) => operation.fragments.map((fragment) => `${fragment.file}\0${fragment.name}`)));
    const left = stale.flatMap((part) => part.operation.fragments).filter((fragment) => !included.has(`${fragment.file}\0${fragment.name}`)).map((fragment) => fragment.file);
    yield;
    if (this.compiler.mayLoseReads(changed, left, now)) return yield* this.resetSteps(yield* this.compiler.checkSteps());
    // Those whose modules changed (or that are new): their reads found again, in their modules only.
    const found = fresh.filter((operation) => {
      const part = kept.get(operation.name);
      return !part || [operation.file, ...operation.dependencies, ...fieldModules([operation])].some((file) => !part.files.has(file));
    });
    // Their reads found again where a read can land in them: their modules and their fragments', and the modules that read
    // a member those hand the data to (a function given its data in another module, whose parameter is a structural type,
    // reads it there), as a whole check finds them reading every module.
    const depends = this.dependsOf();
    const reads: ReadIndex = found.length ? yield* this.readsOf(found) : new Map();
    const places = placesOf(this.compiler);
    for (const operation of fresh) {
      const part = kept.get(operation.name);
      // Its modules and its document the same: all of it is.
      if (part && !found.includes(operation) && part.operation.id === operation.id) {
        parts.set(operation.name, part);
        continue;
      }
      yield;
      const again = found.includes(operation) || !part;
      const made = partOf(this.compiler, operation, again ? reads : part.reads, places, depends);
      parts.set(operation.name, { ...made, readers: again ? readersOf(this.compiler, operation, reads) : part.readers });
    }
    return yield* this.snapshotSteps(parts);
  }

  /** The operations with a field that one of these modules reads, or read, as a member it was handed to (see `Part.readers`). */
  private *readElsewhere(parts: ReadonlyMap<string, Part>, changed: ReadonlySet<string>): Steps<Part[]> {
    const members = new Set([...parts.values()].flatMap((part) => [...(part.readers?.members ?? [])]));
    const names = new Set([...members].map((key) => key.slice(0, key.indexOf('\0'))));
    const read = new Set<string>();
    if (names.size) {
      for (const file of changed) {
        yield;
        const analysis = this.compiler.unanalysed(file);
        for (const { field, declarations } of analysis?.plainReadsIn(0, analysis.sourceText.length, names) ?? []) {
          for (const declaration of declarations) read.add(memberKey(field, declaration));
        }
      }
    }
    return [...parts.values()].filter(({ readers }) =>
      !!readers && ([...changed].some((file) => readers.files.has(file)) || [...read].some((key) => readers.members.has(key))));
  }

  /** Where these operations' fields are read. */
  private *readsOf(operations: readonly LinkedOperation[]): Steps<ReadIndex> {
    const modules = fieldModules(operations);
    for (const file of modules) {
      yield;
      this.compiler.analyze(file);
    }
    yield;
    const handed = this.compiler.handedBy(modules);
    return yield* readIndexSteps(this.compiler, handed.readers, { operations, handed });
  }

  /** The snapshot of these parts, which the tracker keeps from then on. */
  private *snapshotSteps(parts: Map<string, Part>): Steps<Snapshot> {
    const sorted = [...parts.values()].sort((a, b) => compare(a.operation.name, b.operation.name) || compare(a.operation.id, b.operation.id));
    const snapshot = yield* assembleSteps(this.compiler, sorted, this.sections);
    this.parts = parts;
    return snapshot;
  }
}
