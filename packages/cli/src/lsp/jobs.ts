/**
 * One job of the server on a project's compiler: the changes since the last one given to it, then
 * the stage's check, its diagnostics with ranges in the text checked and the kind of each (see
 * stages.ts). Runs in the project's worker thread.
 */
import { realpathSync } from 'node:fs';
import { CheckCancelled, generatedMember, hasByteOrderMark, hoverAt, readsAt, sourceText, type CheckOptions, type Compiler, type Diagnostic } from '@tactiql/compiler';
import { checkedProject } from './checked.ts';
import { keyOf, kindOf } from './stages.ts';
import { LineIndex } from './text.ts';
import { markedOnDisk, placesOf, wireOf, type HoverAnswer, type HoverAsk, type Job, type JobResult, type ReferencesAnswer, type ReferencesAsk, type WireDiagnostic } from './wire.ts';

/** Of each compiler, the files it has as buffers, and whether each began with a byte order mark (which the checker drops). */
const buffers = new WeakMap<Compiler, Map<string, boolean>>();
/** Of each compiler, the name the server knows each file of a result by (`serverName`), until a file is created or deleted. */
const serverNames = new WeakMap<Compiler, Map<string, string>>();

/**
 * The name the server knows a file by, of the name the program knows it by. The checker names a
 * module outside `include` that an import names in another case by the import's spelling (on a
 * volume that ignores case); the server names every file as it is on disk (`realpathSync.native`).
 * Only a difference of case is taken: the program's names are symbolic links resolved already.
 */
function serverNameOf(c: Compiler): (file: string) => string {
  let names = serverNames.get(c);
  if (!names) serverNames.set(c, (names = new Map()));
  const known = names;
  return (file) => {
    let name = known.get(file);
    if (name === undefined) {
      try {
        name = realpathSync.native(file);
      } catch {
        name = file;
      }
      if (name.toLowerCase() !== file.toLowerCase()) name = file;
      known.set(file, name);
    }
    return name;
  };
}

/**
 * `cancelled`: asked while the stage's checks run (see `CheckOptions`), true once the server has a
 * newer text than the job's. A check stopped so returns a result marked `cancelled`, with no
 * diagnostics, of every file it was given: the server drops it as a result of older text and
 * queues those files again.
 */
export function runJob(c: Compiler, job: Job, cancelled?: () => boolean): JobResult {
  const started = performance.now();
  let marks = buffers.get(c);
  if (!marks) buffers.set(c, (marks = new Map()));
  for (const [file, text] of Object.entries(job.overlay)) marks.set(file, hasByteOrderMark(text));
  for (const file of job.restored) marks.delete(file);
  // A file renamed in another case is deleted and created.
  if (job.created.length || job.deleted.length) serverNames.delete(c);
  // A document the checker reads as the file, whose file it last read with other text: read again.
  const changed = [...job.changed];
  for (const [file, text] of Object.entries(job.asOnDisk)) {
    const held = c.sourceTextOf(file);
    if (held !== undefined && held !== sourceText(text) && !changed.includes(file)) changed.push(file);
  }
  // A watched change of a module of the project, before or after it (a file created, deleted).
  const onDisk = [...job.changed, ...job.created, ...job.deleted];
  const modulesBefore = onDisk.length ? new Set(c.sourceFiles()) : undefined;
  if (Object.keys(job.overlay).length || job.restored.length || changed.length || job.created.length || job.deleted.length) {
    c.update({ overlay: job.overlay, restored: job.restored, changed, created: job.created, deleted: job.deleted });
  }
  const modulesAfter = modulesBefore && new Set(c.sourceFiles());
  const projectChanged = onDisk.some((file) => modulesBefore!.has(file) || modulesAfter!.has(file));
  try {
    return checkStage(c, job, projectChanged, started, { cancelled });
  } catch (error) {
    if (!(error instanceof CheckCancelled)) throw error;
    return { type: 'result', stage: job.stage, generation: job.generation, covered: job.stage === 'full' ? [] : job.files, outside: [], scope: [], projectChanged, diagnostics: [], ms: performance.now() - started, cancelled: true };
  }
}

/** The stage's own checks, once the compiler has the job's changes. */
function checkStage(c: Compiler, job: Job, projectChanged: boolean, started: number, options: CheckOptions): JobResult {
  const named = serverNameOf(c);
  const wired = wireOf((file) => c.sourceTextOf(file), markedOf(c));
  // Under the server's names (the compiler takes either name of a file).
  const wire = (found: Diagnostic, kind: Parameters<typeof wired>[1]) => wired({
    ...found,
    file: named(found.file),
    ...(found.related ? { related: found.related.map((each) => ({ ...each, file: named(each.file) })) } : {}),
    ...(found.fix ? { fix: { ...found.fix, edits: found.fix.edits.map((edit) => ({ ...edit, file: named(edit.file) })) } } : {}),
  }, kind);
  const covered: string[] = [];
  const outside: string[] = [];
  const scope: string[] = [];
  const diagnostics: WireDiagnostic[] = [];
  // The file a module is known by in the project (its analysis's).
  const modules = (files: readonly string[]) => files.flatMap((file) => {
    const analysis = c.analyze(file);
    if (!analysis) outside.push(file);
    return analysis ? [analysis.file] : [];
  });
  // What a module's own analysis finds, and what a check of the module alone finds (with its
  // notes): the stages that can know a diagnostic (see stages.ts). After a check, the scoped check
  // of one module is mostly what that check already linked.
  const own = new Map<string, Set<string>>();
  const ownOf = (file: string) => {
    let keys = own.get(file);
    if (!keys) own.set(file, (keys = new Set((c.moduleDiagnostics(file) ?? []).map(keyOf))));
    return keys;
  };
  const scoped = new Map<string, Diagnostic[]>();
  const scopedOf = (file: string) => {
    let found = scoped.get(file);
    if (!found) {
      const checked = c.check([file], options);
      scoped.set(file, (found = [...checked.diagnostics, ...c.checkedNotes(checked, [file], options)].filter((diagnostic) => diagnostic.file === file)));
    }
    return found;
  };
  if (job.stage === 'module') {
    for (const file of modules(job.files)) {
      covered.push(named(file));
      for (const diagnostic of c.moduleDiagnostics(file) ?? []) if (diagnostic.file === file) diagnostics.push(wire(diagnostic, 'module'));
    }
  } else if (job.stage === 'file') {
    const files = [...new Set(modules(job.files))];
    if (files.length) {
      const checked = c.check(files, options);
      for (const diagnostic of [...checked.diagnostics, ...c.checkedNotes(checked, files, options)]) {
        diagnostics.push(wire(diagnostic, kindOf(diagnostic, ownOf(diagnostic.file), undefined)));
      }
      covered.push(...files.map(named));
    }
  } else {
    // What tactiql check reports: the operations snapshot's diagnostic too.
    const checked = checkedProject(c, options);
    // What a file stage would find of it, checking the open documents: the kind it may clear.
    const open = job.files.filter((file) => c.analyze(file));
    let linked: Set<string> | undefined;
    const linkedKeys = () => {
      if (!linked) {
        const found = open.length ? c.check(open, options) : undefined;
        linked = new Set(found ? [...found.diagnostics, ...c.checkedNotes(found, open, options)].map(keyOf) : []);
      }
      return linked;
    };
    scope.push(...open.map((file) => named(c.analyze(file)!.file)));
    const keysOf = new Map<string, Set<string>>();
    const scopedKeys = (file: string) => {
      let keys = keysOf.get(file);
      // A file no module of the project (a package.json the installed Graphcache is read from): no check of its own finds it.
      if (!keys) keysOf.set(file, (keys = new Set(c.analyze(file) ? scopedOf(file).map(keyOf) : [])));
      return keys;
    };
    for (const diagnostic of checked.diagnostics) {
      const kind = kindOf(diagnostic, ownOf(diagnostic.file), scopedKeys(diagnostic.file));
      diagnostics.push(wire(diagnostic, kind === 'project' && linkedKeys().has(keyOf(diagnostic)) ? 'file' : kind));
    }
    covered.push(...c.sourceFiles().map(named));
  }
  return { type: 'result', stage: job.stage, generation: job.generation, covered, outside, scope, projectChanged, diagnostics, ms: performance.now() - started };
}


/** Said after a hover whose operations are not computed yet: the save's whole check computes them. */
export const PENDING_NOTE = 'Saving the file computes them.';

/**
 * A hover (`hoverAt` with `operations: 'known'`: the read's module, and the operations only where
 * the last whole check holds them), only while the compiler holds the text it was asked in: never
 * an answer from another text. No check is made for it, and it never links the operations itself:
 * it costs about a module stage. The position is moved into the compiler's offsets (past a byte
 * order mark) and the read's range back into the text asked in.
 */
export function runHover(c: Compiler, ask: HoverAsk): HoverAnswer {
  const started = performance.now();
  const answer = (hover: HoverAnswer['hover']): HoverAnswer => ({ type: 'hover', id: ask.id, hover, ms: performance.now() - started });
  if (c.sourceTextOf(ask.file) !== sourceText(ask.text)) return answer(undefined);
  const index = new LineIndex(ask.text);
  const shift = hasByteOrderMark(ask.text) ? 1 : 0;
  const found = hoverAt(c, ask.file, Math.max(0, index.offset(ask.position) - shift), { operations: 'known' });
  return answer(found && { markdown: found.pending ? `${found.markdown} ${PENDING_NOTE}` : found.markdown, range: index.range(found.start + shift, found.end + shift) });
}

/** Whether the text the editor has of a file starts with a byte order mark: its buffer's, else the file's. */
function markedOf(c: Compiler): (file: string) => boolean {
  const marks = buffers.get(c);
  return (file) => marks?.get(file) ?? markedOnDisk(file);
}

/**
 * The places `readsAt` lists for the read or the generated member at a position, in the text of
 * the document asked about, the members of their fields first with `declaration`; nothing unless
 * the compiler holds that text. Every place is a range in its file's text as the editor has it.
 */
export function runReferences(c: Compiler, ask: ReferencesAsk): ReferencesAnswer {
  const started = performance.now();
  const answer = (locations: ReferencesAnswer['locations']): ReferencesAnswer => ({ type: 'references', id: ask.id, locations, ms: performance.now() - started });
  if (c.sourceTextOf(ask.file) !== sourceText(ask.text)) return answer(undefined);
  const shift = hasByteOrderMark(ask.text) ? 1 : 0;
  const found = readsAt(c, ask.file, Math.max(0, new LineIndex(ask.text).offset(ask.position) - shift));
  if (!found) return answer(undefined);
  const places = placesOf((file) => c.sourceTextOf(file), markedOf(c));
  const members = ask.declaration ? found.fields.flatMap((field) => generatedMember(c, field) ?? []) : [];
  const named = serverNameOf(c);
  return answer([...members, ...found.reads].map((place) => ({ file: named(place.file), range: places.range(place.file, place.start, place.end) })));
}
