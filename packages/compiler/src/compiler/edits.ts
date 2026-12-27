/**
 * Files that changed (`update`): what an edit can alter, told from its text and its declarations before anything is
 * analysed again.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import '../analysis/analysis-frames.ts';
import { readSourceText, sourceText } from '../shared/source-text.ts';
import { programNamesOf, sameFile } from '../shared/file-identity.ts';
import { type Ast, type Sync } from '../checker/backend.ts';
import { CheckerEnded } from '../checker/checker-failure.ts';
import type { Fields } from '../link/shared-fields.ts';
import { NAMED, NAMED_ANYHOW, ownFrame, WHOLE_PROJECT, within } from '../checker/text-reads.ts';
import { type EditEffect, type OutputReads, type PendingEdit, type RecordedFrame, onlyTrivia, declaresItsText, FIELDS_ON, READERS_OF, fieldsOn, readersOf, CARRIED, type UpdateOptions, type Carried, sameCarried } from './compiler-types.ts';
import { sameCode } from './same-code.ts';
import { Snapshots } from './snapshots.ts';

/** What a file imports, and under which names: the text of its import statements, and each module it names anywhere. */
function importsIn(source: Ast.SourceFile, k: typeof Ast.SyntaxKind): string {
  const statements = source.statements.filter((statement) => statement.kind === k.ImportDeclaration || statement.kind === k.ImportEqualsDeclaration);
  return JSON.stringify([source.imports.map((specifier) => (specifier as Ast.StringLiteral).text), statements.map((statement) => statement.getText(source))]);
}

/** Whether an `entered` id is an answer of the index of reads. */
const ofIndex = (id: string) => id.startsWith(FIELDS_ON) || id.startsWith(READERS_OF);

export abstract class Edits extends Snapshots {
  /**
   * Brings the compiler up to date with file changes. Invalidates all analyses. A text given (an
   * overlay, a file read again) is taken without its byte order mark, as the checker reads a file
   * (see source-text.ts): offsets are in the text without it, whichever way it came.
   *
   * A file named otherwise than the program knows it by (another case, a symlinked directory: see file-identity.ts) is
   * taken under the program's name, so the overlay holds one key per file. An update that throws leaves the compiler
   * on the snapshot and overlay it had before: the next update does not meet what made it throw.
   */
  update(options: UpdateOptions = {}): void {
    const { everythingAt } = this;
    within(ownFrame(), () => this.recordContributions());
    const overlayBefore = new Map(this.overlay);
    const shadowedBefore = new Set(this.shadowed);
    // Without writes, the generated files in memory stay what codegen writes, whatever happens on disk.
    const generated = (file: string) => !this.generatedInMemory.has(file);
    // Each file under the name the program knows it by (`knownName`); a file created is not in the program yet.
    const named = (files: readonly string[] | undefined) => (files ?? []).map((file) => this.knownName(file)).filter(generated);
    const created = (options.created ?? []).filter(generated);
    const deleted = named(options.deleted);
    let changed = named(options.changed);
    const overlaid = Object.entries(options.overlay ?? {}).map(([file, text]) => {
      const name = this.setOverlay(file, sourceText(text));
      this.shadowed.delete(name);
      return name;
    });
    // Snapshots keep earlier overlays, so a file that changed on disk has to be
    // overlaid again with what is there now: in this update only, when it is no longer overlaid.
    const once = new Map<string, string>();
    for (const file of named(options.restored)) {
      if (this.overlayKeyOf(file) === undefined) continue;
      this.setOverlay(file, undefined);
      this.shadowed.add(file);
      if (existsSync(file)) once.set(file, readSourceText(file));
      else if (!deleted.includes(file)) deleted.push(file);
    }
    for (const file of deleted) {
      if (this.overlayKeyOf(file) === undefined) continue;
      this.setOverlay(file, undefined);
      this.shadowed.add(file);
    }
    for (const file of created) if (this.shadowed.has(file) && existsSync(file)) once.set(file, readSourceText(file));
    const gone: string[] = [];
    for (const file of changed) {
      const overlayed = this.overlayKeyOf(file) !== undefined;
      if (!overlayed && !this.shadowed.has(file)) continue;
      if (existsSync(file)) {
        if (overlayed) this.setOverlay(file, readSourceText(file));
        else once.set(file, readSourceText(file));
      } else {
        // The snapshot would keep the last text it was given: the file is deleted.
        if (overlayed) {
          this.setOverlay(file, undefined);
          this.shadowed.add(file);
        }
        gone.push(file);
      }
    }
    if (gone.length) {
      changed = changed.filter((file) => !gone.includes(file));
      deleted.push(...gone);
    }
    const edited = [...changed, ...overlaid, ...once.keys()];
    // The files changed only after their last token (`afterLastToken`): every node of theirs is what it was.
    const inert = !created.length && !deleted.length ? within(ownFrame(), () => this.afterLastToken(edited, once)) : new Map<string, string>();
    // What the edit record reads (the declarations of the changed files, before and after) is its own, owed by no frame.
    const pending = within(ownFrame(), () => this.editBefore(edited, { ...options, created, deleted }, new Set(inert.keys())));
    const semantic = edited.filter((file) => !inert.has(file));
    // Nothing any module reads changed: the project's queries stay as they are.
    let quiet = edited.length > 0 && !semantic.length && !created.length && !deleted.length;
    const local = semantic.length > 0 && !created.length && !deleted.length && semantic.every((file) => this.isProjectSource(file));
    const changes = local ? semantic : [];
    // Both sides of an import edit count. Let go of once the new program is there to tell whether the code changed at all.
    const region = quiet ? undefined : this.contributionRegion(changes);
    const were = changes.map((file) => within(ownFrame(), () => this.program.getSourceFile(file)));
    let noCode = new Set<string>();
    // The files whose imports are others now: all that changed, until the program after tells.
    let importing: readonly string[] = semantic;
    const previousFiles = this.queryFields.initialized ? this.programFiles() : undefined;
    const previous = this.snapshot;
    const layer = [...this.overlay, ...once];
    try {
      this.snapshot = previous.update({
        fileNotifications:
          changed.length || created.length || deleted.length
            ? { changed: [...changed], created: [...created], deleted: [...deleted] }
            : undefined,
        fileSystem: layer.length ? this.backend.fs.createFileSystemLayer(layer) : undefined,
        ensurePrograms: true,
      });
      if (!local && !quiet) this.callers.resetResolutions();
      this.bind();
      // The checker read the file after it was judged: when it holds another text now, it is an edit like any other,
      // whose region of the project's queries was not taken before the change: they are all taken again.
      const moved = [...inert].filter(([file, text]) => within(ownFrame(), () => this.program.getSourceFile(file))?.text !== text).map(([file]) => file);
      if (moved.length) {
        for (const file of moved) inert.delete(file);
        quiet = false;
        this.callers.resetResolutions();
        this.queryFields.invalidate();
        this.invalidateQueries();
      }
      // (The nodes of the program before are read while its snapshot is there.)
      if (!moved.length && local) {
        const { SyntaxKind } = this.backend.ast;
        const kept = changes.filter((file, index) => within(ownFrame(), () => {
          const [was, is] = [were[index], this.program.getSourceFile(file)];
          return !!was && !!is && sameCode(was, is, SyntaxKind);
        }));
        noCode = new Set(kept);
        importing = changes.filter((file, index) => within(ownFrame(), () => {
          const [was, is] = [were[index], this.program.getSourceFile(file)];
          return !was || !is || importsIn(was, SyntaxKind) !== importsIn(is, SyntaxKind);
        }));
        if (kept.length === changes.length) quiet = true;
      }
      if (!quiet) this.invalidateFieldContributions(region);
    } catch (error) {
      // The checker refused the update (two spellings of one file, a path it cannot take) or took it and has no
      // project after it: back to the snapshot, overlay and shadowed files before, which the next update builds on.
      this.overlay = overlayBefore;
      this.shadowed.clear();
      for (const file of shadowedBefore) this.shadowed.add(file);
      this.edit = undefined;
      this.editRest = undefined;
      this.inertInUpdate = new Set();
      this.noCodeInUpdate = new Set();
      if (this.snapshot !== previous) {
        const failed = this.snapshot;
        this.snapshot = previous;
        if (!(error instanceof CheckerEnded)) {
          failed.dispose();
          this.bind();
        }
      }
      throw error;
    }
    previous.dispose();
    if (previousFiles) {
      const next = this.programFiles();
      if (previousFiles.length !== next.length || previousFiles.some((file, i) => file !== next[i])) {
        this.queryFields.invalidate();
        this.invalidateQueries();
      }
      else if (!quiet) this.invalidateFieldContributions(this.contributionRegion(changes));
    }
    this.inertInUpdate = new Set(inert.keys());
    this.noCodeInUpdate = noCode;
    this.editRest = undefined;
    this.edit = pending && within(ownFrame(), () => this.editAfter({ ...pending, inert: this.inertInUpdate }));
    for (const file of edited) this.editedAt.set(file, this.generation);
    for (const file of importing) this.importedAt.set(file, this.generation);
    // Edits of files of the program, each known for what it changed: other changes stay the last that were not.
    if (this.edit && !this.edit.everything) {
      this.everythingAt = everythingAt;
      for (const file of this.edit.declarations) this.declaredAt.set(file, this.generation);
    }
    // (Kept while a module's part of the index may stand: it is not analysed again, and would say them again.)
    if (!this.queryFields.filled) {
      this.projectWideLookup = false;
      this.searchedMembers.clear();
      this.callerNames.clear();
      this.watchesImporters.clear();
    }
  }

  /**
   * The name to take a file by that `path` names, as an update gives it: the name the program knows the file by when
   * `path` spells one of its files otherwise (see file-identity.ts), else `path`. Candidates share the name's letters;
   * the file system decides whether one is the file.
   */
  protected knownName(path: string): string {
    const known = this.programNames ??= programNamesOf(this.programFiles());
    if (known.files.has(path)) return path;
    const candidates = known.byLetters.get(basename(path).toLowerCase());
    return candidates?.find((file) => sameFile(file, path)) ?? path;
  }

  /** The overlay's key for the file `name` names, under whichever spelling it was overlaid. */
  protected overlayKeyOf(name: string): string | undefined {
    if (this.overlay.has(name)) return name;
    const letters = basename(name).toLowerCase();
    for (const key of this.overlay.keys()) if (basename(key).toLowerCase() === letters && sameFile(key, name)) return key;
    return undefined;
  }

  /**
   * Overlays a file (or drops its overlay, for undefined) under `knownName`, dropping an overlay of the file under
   * another spelling (one set while the program knew the file by another name): two spellings of one file in one
   * request are a request the checker refuses. Returns the name taken.
   */
  private setOverlay(path: string, text: string | undefined): string {
    const name = this.knownName(path);
    const key = this.overlayKeyOf(name);
    if (key !== undefined) this.overlay.delete(key);
    if (text !== undefined) this.overlay.set(name, text);
    return name;
  }

  /**
   * Whether the last update changed this file only after its last token (comments or blank lines added, changed or
   * removed at its end): every token of it, and so every node, is where and what it was, and nothing another module
   * reads of it changed. Its own module's output may (it holds its text).
   */
  changedOnlyAtEnd(file: string): boolean {
    return this.inertInUpdate.has(this.knownName(file));
  }

  /**
   * Whether the last update changed no code of this file: comments, white space, the text of a host element or a string
   * attribute only the page shows (see `sameCode`), or only what comes after its last token. Its nodes may have moved, so
   * a module whose output names a place in it (a diagnostic's line) may say another; nothing else it compiles to changes.
   */
  changedNoCode(file: string): boolean {
    const name = this.knownName(file);
    return this.noCodeInUpdate.has(name) || this.inertInUpdate.has(name);
  }

  /**
   * Of the files an update changes, those whose new text (an overlay's, a shadowed file's in `once`, else the one on disk)
   * keeps the old text up to the end of its last token and has only comments and white space after it, as the old one
   * did: by the new text they were judged by (the update checks the checker took that one). A file with no token is not
   * one (a comment there can be a triple-slash directive or a pragma), nor one whose end starts right after its last
   * token with something other than white space.
   */
  private afterLastToken(edited: readonly string[], once: ReadonlyMap<string, string>): Map<string, string> {
    const inert = new Map<string, string>();
    for (const file of new Set(edited)) {
      // A path the checker refuses (an empty one) is no file of the program: the update's own refusal, after this, puts
      // the compiler back as it was.
      const before = (() => {
        try {
          return this.program.getSourceFile(file);
        } catch {
          return undefined;
        }
      })();
      if (!before) continue;
      const end = before.endOfFileToken.pos;
      if (end <= 0) continue;
      const overlaid = this.overlayKeyOf(file);
      const now = overlaid !== undefined ? this.overlay.get(overlaid) : once.get(file) ?? (existsSync(file) ? readSourceText(file) : undefined);
      if (now === undefined) continue;
      if (now === before.text) {
        inert.set(file, now);
        continue;
      }
      if (now.length < end || !now.startsWith(before.text.slice(0, end))) continue;
      if (onlyTrivia(before.text, end) && onlyTrivia(now, end)) inert.set(file, now);
    }
    return inert;
  }

  /**
   * What the compiled output of a module was made from: what its analysis, its links and its code read, and what the
   * modules they asked read to answer. Undefined when it was made from every file. Taken when the module is compiled,
   * and good for later updates (see `readsNothingOf`, `namesNothingFor`), which tell more than `dependencyOf`: that
   * lists every file the module's types can come from.
   */
  outputReads(module: string): OutputReads | undefined {
    return this.readsFrom(module, [module, `link:${module}`, `output:${module}`]);
  }

  /** What some frames of a module read (see `outputReads`). */
  private readsFrom(module: string, frames: readonly string[]): OutputReads | undefined {
    this.readsKept = true;
    // (Whether the server runs a module is told from the imports and directives of every file on the way.)
    if (within(ownFrame(), () => this.dependsOnImporters(module))) return undefined;
    const files = new Set(this.unattributed.keys());
    let named: Set<string> | undefined = new Set<string>();
    const seen = new Set<string>();
    const queue = [...frames];
    while (queue.length) {
      const id = queue.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if (id === WHOLE_PROJECT) return undefined;
      if (id.startsWith(NAMED)) {
        if (id === NAMED_ANYHOW) named = undefined;
        else named?.add(id.slice(NAMED.length));
        continue;
      }
      const question = this.questionFrames.get(id);
      const file = question?.file ?? id.replace(/^(?:link|output):/, '');
      const frame = question ?? (file === id ? this.analysisUses : id.startsWith('link:') ? this.linkUses : this.outputUses).get(file);
      if (!frame) continue;
      files.add(file);
      for (const text of frame.texts) files.add(text);
      queue.push(...frame.entered);
    }
    files.delete(module);
    return { generation: this.generation, files, named };
  }

  /**
   * Whether an edited file is one an output depends on by its types alone (`dependencyOf` lists it, as each file they can
   * come from): the output was made without its text, and each change since was an edit of files of the program that left
   * what this file declares as it was. Never for a change the compiler was not told of as such an edit (the schema's).
   */
  readsNothingOf(file: string, reads: OutputReads): boolean {
    const name = this.knownName(file);
    return !reads.files.has(file) && this.everythingAt <= reads.generation && (this.editedAt.get(name) ?? 0) > reads.generation &&
      (this.declaredAt.get(name) ?? 0) <= reads.generation;
  }

  /**
   * Whether an edited file has nothing that a search of the project's files made for an output would find now (the callers
   * of a function, the readers of a context: `dependencyOf` lists what was searched for in `importersOf`). None found the
   * file before, or the output would have read it; and it imports what it did, and names none of what was searched.
   */
  namesNothingFor(file: string, reads: OutputReads): boolean {
    return this.readsNothingOf(file, reads) && (this.importedAt.get(this.knownName(file)) ?? 0) <= reads.generation &&
      !!reads.named && !this.callerIndex().holdsAny(this.knownName(file), reads.named);
  }

  /** Records what the modules analysed for the index of reads were made from, before an update lets their analyses go. */
  private recordContributions(): void {
    for (const file of this.queryFields.takeAnalysed()) {
      const reads = this.readsFrom(file, [file]);
      if (reads) this.contributionReads.set(file, reads);
      else this.contributionReads.delete(file);
    }
  }

  /**
   * Whether a module reads on each type what it did when the index of reads took it: every change since was an edit the
   * compiler took of another file, which its analysis read nothing of and which holds nothing it searched for.
   */
  protected contributionStands(module: string): boolean {
    const reads = this.contributionReads.get(module);
    if (!reads || this.everythingAt > reads.generation) return false;
    // (In a frame of its own: whoever asks owes what the index answers, not what tells that it need not be asked.)
    return within(ownFrame(), () => [...this.editedAt].every(([file, at]) => at <= reads.generation ||
      (file !== this.knownName(module) && this.namesNothingFor(file, reads))));
  }

  /** What the last `update` makes fall of what the check before it computed; undefined when nothing had been computed. */
  lastEdit(): EditEffect | undefined {
    // What modules read by type is compared when asked, not in `update`: it analyses the modules that fell.
    const rest = this.editRest;
    this.editRest = undefined;
    if (rest) within(ownFrame(), rest);
    return this.edit;
  }

  private editBefore(edited: readonly string[], options: UpdateOptions, inert: ReadonlySet<string>): PendingEdit | undefined {
    if (!this.readsKept && !this.analysisUses.size && !this.linkUses.size && !this.outputUses.size) return undefined;
    const start = performance.now();
    const changed = [...new Set(edited)].sort();
    const frames = new Map<string, RecordedFrame>();
    for (const [file, uses] of this.analysisUses) frames.set(file, { file, texts: uses.texts, entered: uses.entered });
    for (const [file, uses] of this.linkUses) frames.set(`link:${file}`, { file, texts: uses.texts, entered: uses.entered });
    for (const [file, uses] of this.outputUses) frames.set(`output:${file}`, { file, texts: uses.texts, entered: uses.entered });
    for (const [id, frame] of this.questionFrames) frames.set(id, { file: frame.file, texts: frame.texts, entered: frame.entered, question: true });
    const none = { importers: new Map(), digests: new Map(), program: new Set<string>() };
    if (options.created?.length || options.deleted?.length) return { changed, frames, everything: "a file created or deleted: the program's files change", ...none, ms: performance.now() - start };
    // A package's file changes with an install, which can change what any module sees; the import index holds no package files.
    const installed = changed.find((file) => file.includes('/node_modules/'));
    if (installed) return { changed, frames, everything: `${installed} is a package's file`, ...none, ms: performance.now() - start };
    const inProgram = new Set(this.programFiles());
    // A config file, a schema, a package.json: what it changes reaches every module.
    const outside = changed.find((file) => !inProgram.has(file));
    if (outside) return { changed, frames, everything: `${outside} is no file of the program`, ...none, ms: performance.now() - start };
    try {
      const importers = new Map(changed.map((file) => [file, this.importersOf([file])] as const));
      const readings = [...frames.values()].some((frame) => [...frame.entered].some(ofIndex)) ? this.queryFields.readings() : undefined;
      const carried = [...frames.values()].some((frame) => frame.entered.has(CARRIED)) ? new Map(this.carriedInSnapshot) : undefined;
      return { changed, frames, program: inProgram, importers, digests: this.declarationDigests(changed.filter((file) => !inert.has(file))).digests, readings, carried, ms: performance.now() - start };
    } catch (error) {
      // The record never stops an update: what it could not take makes every frame fall.
      return { changed, frames, everything: this.recordFailed('before', error), ...none, ms: performance.now() - start };
    }
  }

  /** The answers of the index of reads (`fieldsOn`, `readersOf`) that are others than before (`PendingEdit.readings`); true for all of them, when a module cannot be analysed now. */
  private readOtherwise(before: ReadonlyMap<string, Fields>): ReadonlySet<string> | true {
    const answers = new Set<string>();
    try {
      this.queryFields.fieldsOf('', () => this.schemaModules(), (file) => this.analyze(file));
    } catch (error) {
      if (error instanceof CheckerEnded) throw error;
      return true;
    }
    const after = this.queryFields.readings();
    for (const file of new Set([...before.keys(), ...after.keys()])) {
      const [was, now] = [before.get(file), after.get(file)];
      if (was === now) continue;
      for (const type of new Set([...(was?.keys() ?? []), ...(now?.keys() ?? [])])) {
        const [a, b] = [was?.get(type), now?.get(type)];
        for (const entry of [...(a ?? []), ...(b ?? [])]) {
          if (a?.has(entry) && b?.has(entry)) continue;
          answers.add(fieldsOn(type));
          answers.add(readersOf(entry.replace(/\(.*$/s, '')));
        }
      }
    }
    return answers;
  }

  /** Whether one of these mutations carries other fields for the project's queries now (`carriedBy`); true for none known. */
  private carriesOtherwise(records: readonly Carried[] | undefined): boolean {
    if (!records?.length) return true;
    try {
      return records.some(({ first, entities, fields }) => !sameCarried(this.carriedBy(first, entities), fields));
    } catch (error) {
      if (error instanceof CheckerEnded) throw error;
      return true;
    }
  }

  private editAfter(pending: PendingEdit): EditEffect {
    const start = performance.now();
    const { changed, frames } = pending;
    let everything = pending.everything;
    // A file that joins or leaves the program (an import added or dropped, a test module emptied): what any import
    // resolves to may change, and a file that left has no declarations to take.
    if (!everything) {
      const now = new Set(this.programFiles());
      const left = [...pending.program].find((file) => !now.has(file));
      const joined = left ? undefined : [...now].find((file) => !pending.program.has(file));
      if (left) everything = `${left} left the program`;
      else if (joined) everything = `${joined} joined the program`;
    }
    let declarations: string[] = [];
    // A file changed only after its last token: no node of it changed, so what other modules read of it is what it was.
    const inert = pending.inert ?? new Set<string>();
    const read = changed.filter((file) => !inert.has(file));
    if (!everything && read.length) {
      try {
        const after = this.declarationDigests(read);
        declarations = read.filter((file) => declaresItsText(file) || after.broken.has(file) || after.digests.get(file) !== pending.digests.get(file));
      } catch (error) {
        everything = this.recordFailed('after', error);
      }
    }
    const edited = new Set(changed);
    const readers = new Set(read);
    const reached = new Set(declarations.flatMap((file) => pending.importers.get(file) ?? [file]));
    const falls = new Set<string>();
    // Those said: a question's frame passes on that it fell, to its module and to whoever asked it.
    const said = new Set<string>();
    const fall = (id: string, frame: RecordedFrame) => {
      falls.add(id);
      if (!frame.question) said.add(id);
    };
    for (const [id, frame] of frames) {
      if (everything || edited.has(frame.file) || reached.has(frame.file) || (readers.size && frame.entered.has(WHOLE_PROJECT)) || [...frame.texts].some((file) => readers.has(file))) fall(id, frame);
    }
    // A frame that entered one that fell owes what it owes.
    const spread = () => {
      for (let grew = true; grew; ) {
        grew = false;
        for (const [id, frame] of frames) {
          if (falls.has(id) || ![...frame.entered].some((entered) => falls.has(entered))) continue;
          fall(id, frame);
          grew = true;
        }
      }
    };
    spread();
    // A frame that entered an answer of the index of reads (`fieldsOn`, `readersOf`) falls when that is another now.
    const effect = { changed, declarations, ...(everything ? { everything } : {}), inert: changed.filter((file) => inert.has(file)), falls: said, ms: pending.ms + performance.now() - start };
    const { readings: before, carried } = pending;
    this.editRest = everything || (!before && !carried) ? undefined : () => {
      const rest = performance.now();
      const answers = before ? this.readOtherwise(before) : new Set<string>();
      const readsOtherwise = (id: string) => ofIndex(id) && (answers === true || answers.has(id));
      let more = false;
      for (const [id, frame] of frames) {
        if (falls.has(id) || ![...frame.entered].some(readsOtherwise)) continue;
        fall(id, frame);
        more = true;
      }
      if (more) spread();
      // A frame still standing that took what a mutation carries: it falls when that answer is another now.
      for (const [id, frame] of frames) {
        if (falls.has(id) || !frame.entered.has(CARRIED) || !this.carriesOtherwise(carried?.get(id))) continue;
        fall(id, frame);
        more = true;
      }
      if (more) spread();
      effect.ms += performance.now() - rest;
    };
    return effect;
  }

  private recordFailed(when: 'before' | 'after', error: unknown): string {
    // A checker that ended is no failure of the record: the update that goes on says it.
    if (error instanceof CheckerEnded) throw error;
    this.editRecordFailures++;
    return `the edit record failed ${when} the change: ${(error as Error).message}`;
  }

  /**
   * The digest of each file's declaration output (one batch: the emit of each script and, after an edit, the syntax
   * errors, which an emit does not report), and the scripts with a syntax error. A declaration file or JSON: its text.
   */
  private declarationDigests(files: readonly string[]): { digests: Map<string, string>; broken: Set<string> } {
    const digest = (text: string) => createHash('sha256').update(text).digest('hex');
    const scripts = files.filter((file) => !declaresItsText(file));
    const digests = new Map<string, string>();
    const broken = new Set<string>();
    for (const file of files) if (declaresItsText(file)) digests.set(file, digest(this.program.getSourceFile(file)?.text ?? ''));
    if (!scripts.length) return { digests, broken };
    const answers = this.api.batch(...scripts.map((file) => this.program.getDeclarationEmit.gen([file])), this.program.getSyntacticDiagnostics.gen(scripts)) as unknown[];
    scripts.forEach((file, index) => {
      // A Map by file name on one backend, a list on the other.
      const outputs = (answers[index] as { outputFiles?: unknown }).outputFiles;
      const list = (outputs instanceof Map ? [...outputs.values()] : Array.isArray(outputs) ? outputs : Object.values(outputs ?? {})) as { text: string }[];
      digests.set(file, digest(list.map((each) => each.text).join('\0')));
    });
    for (const each of answers[scripts.length] as readonly Sync.Diagnostic[]) if (each.category === 1 && each.fileName) broken.add(each.fileName);
    return { digests, broken };
  }
}
