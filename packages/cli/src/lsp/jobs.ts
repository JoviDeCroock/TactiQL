/**
 * One job of the server on a project's compiler: the changes since the last one given to it, then
 * the stage's check, its diagnostics with ranges in the text checked and the kind of each (see
 * stages.ts). Runs in the project's worker thread.
 */
import { realpathSync } from 'node:fs';
import { CheckCancelled, editCost, generatedMember, hasByteOrderMark, hoverAt, lensesIn, listHintsIn, readsAt, resolveLens, schemaAt, sourceText, type CheckOptions, type Compiler, type Diagnostic, type Lens } from '@tactiql/compiler';
import { checkedProject } from './checked.ts';
import { keyOf, kindOf } from './stages.ts';
import { LineIndex, type Position } from './text.ts';
import { markedOnDisk, placesOf, wireOf, type Job, type JobResult, type QuestionAnswer, type QuestionAsk, type WireDiagnostic, type WireLens } from './wire.ts';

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
  // The whole check answers what tactiql check answers, whether or not a watcher said what changed: the files the
  // tsconfig names now (one request to the checker, which lists the directories it includes), against the program's.
  const told = new Set([...job.created, ...job.deleted]);
  const found = job.stage === 'full' ? c.membership() : { created: [], deleted: [] };
  const created = [...job.created, ...found.created.filter((file) => !told.has(file))];
  const deleted = [...job.deleted, ...found.deleted.filter((file) => !told.has(file))];
  // A file renamed in another case is deleted and created.
  if (created.length || deleted.length) serverNames.delete(c);
  // A document the checker reads as the file, whose file it last read with other text: read again.
  const changed = [...job.changed];
  for (const [file, text] of Object.entries(job.asOnDisk)) {
    const held = c.sourceTextOf(file);
    if (held !== undefined && held !== sourceText(text) && !changed.includes(file)) changed.push(file);
  }
  // A watched change of a module of the project, before or after it (a file created, deleted).
  const onDisk = [...job.changed, ...job.created, ...job.deleted];
  const modulesBefore = onDisk.length ? new Set(c.sourceFiles()) : undefined;
  if (Object.keys(job.overlay).length || job.restored.length || changed.length || created.length || deleted.length) {
    c.update({ overlay: job.overlay, restored: job.restored, changed, created, deleted });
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


/**
 * Said after a pending hover, which ends with what is not computed yet (the operations, or whether a plain read's value
 * is schema data): the save's whole check computes it.
 */
export const PENDING_NOTE = 'Saving the file computes this.';

/** Whether the text the editor has of a file starts with a byte order mark: its buffer's, else the file's. */
function markedOf(c: Compiler): (file: string) => boolean {
  const marks = buffers.get(c);
  return (file) => marks?.get(file) ?? markedOnDisk(file);
}

/**
 * An editor's question about an open document (see `Questions`), only while the compiler holds the
 * text it was asked in: never an answer from another text. Positions are moved into the compiler's
 * offsets (past a byte order mark), and what it gives back into each file's text as the editor has
 * it. What each asks of the checker is the compiler call's (`EDITOR_API`).
 */
export function runQuestion(c: Compiler, ask: QuestionAsk): QuestionAnswer {
  const started = performance.now();
  const answer = (found: QuestionAnswer['answer']): QuestionAnswer => ({ type: 'answer', id: ask.id, answer: found, ms: performance.now() - started });
  if (c.sourceTextOf(ask.file) !== sourceText(ask.text)) return answer(undefined);
  const index = new LineIndex(ask.text);
  const shift = hasByteOrderMark(ask.text) ? 1 : 0;
  const offset = (position: Position) => Math.max(0, index.offset(position) - shift);
  const range = (start: number, end: number) => index.range(start + shift, end + shift);
  // Every place under the server's name of its file (`serverNameOf`), in the text the editor has of it.
  const places = () => {
    const at = placesOf((file) => c.sourceTextOf(file), markedOf(c));
    const named = serverNameOf(c);
    return (place: { file: string; start: number; end: number }) => ({ file: named(place.file), range: at.range(place.file, place.start, place.end) });
  };
  const lens = (found: Lens): WireLens => ({ kind: 'lens', name: found.name, title: found.title, range: range(found.start, found.end), resolvable: found.kind === 'fragment' || found.operationKind === 'mutation' });
  switch (ask.kind) {
    case 'hover': {
      // The read's module, and the operations only where the last whole check holds them: it never links the
      // operations itself, so it costs about a module stage.
      const found = hoverAt(c, ask.file, offset(ask.position), { operations: 'known' });
      return answer(found && { markdown: found.pending ? `${found.markdown} ${PENDING_NOTE}` : found.markdown, range: range(found.start, found.end) });
    }
    case 'references': {
      const found = readsAt(c, ask.file, offset(ask.position));
      if (!found) return answer(undefined);
      const members = ask.declaration ? found.fields.flatMap((field) => generatedMember(c, field) ?? []) : [];
      return answer([...members, ...found.reads].map(places()));
    }
    case 'lenses': {
      const found = lensesIn(c, ask.file);
      if (!found) return answer(undefined);
      const costs = ask.cost ? costsOn(c, ask.file, found, ask.cost.base, c.checkedWhole() !== undefined) : new Map<Lens, CostLens[]>();
      return answer(found.flatMap((each) => {
        const shown = lens(each);
        return [shown, ...(costs.get(each) ?? []).map((cost) => ({ ...cost, range: shown.range, resolvable: false }))];
      }));
    }
    case 'lens': {
      // The second stage only while the compiler holds the whole check of its texts: without it, resolveLens would link
      // the project's operations itself, about a whole check. Before, the first stage's title, as lensesIn gives it;
      // the editor asks again after the whole check (the project's refresh).
      const found = c.checkedWhole() ? resolveLens(c, ask.file, ask.name) : lensesIn(c, ask.file)?.find((each) => each.name === ask.name);
      return answer(found && lens(found));
    }
    case 'definition': {
      // The field's line in the schema file. A schema read from an introspection result has none: nothing, as the
      // editor's TypeScript already goes to the field's member in the generated module.
      const lines = (schemaAt(c, ask.file, offset(ask.position)) ?? []).flatMap((definition) =>
        definition.start !== undefined && definition.end !== undefined ? [{ file: definition.file, start: definition.start, end: definition.end }] : []);
      return answer(lines.length ? lines.map(places()) : undefined);
    }
    case 'hints':
      // What is known without a check or a link (hints are asked on every scroll); a read whose hint waits for the whole
      // check shows none until it is made (the project's refresh).
      return answer(listHintsIn(c, ask.file, offset(ask.range.start), offset(ask.range.end), { operations: 'known' }).filter((hint) => !hint.pending).map((hint) => ({ position: index.position(hint.at + shift), label: hint.label, tooltip: hint.tooltip })));
  }
}

type CostLens = Omit<WireLens, 'range' | 'resolvable'>;

/**
 * The cost lenses of a module's operations (`editCost`), each on the line of a lens `lensesIn` gives, so that none adds
 * a line: an operation the module starts on its call's lens; in the second stage, one that includes a fragment the
 * module makes on that fragment's lens; any other is not shown. Of each operation, its first two change lines and how
 * many more, all of its lines on each; in the first stage, what it does not count yet, once a line. The second stage
 * only while the compiler holds the whole check of its texts (`whole`), which it takes from: without it, it would link
 * the project's operations itself.
 */
function costsOn(c: Compiler, file: string, lenses: readonly Lens[], base: string, whole: boolean): Map<Lens, CostLens[]> {
  const out = new Map<Lens, CostLens[]>();
  const entries = editCost(c, file, base, { operations: whole }) ?? [];
  const fragments = whole ? lenses.filter((each) => each.kind === 'fragment').map((each) => ({ lens: each, in: new Set(resolveLens(c, file, each.name)?.operations?.map((operation) => operation.name)) })) : [];
  for (const entry of entries) {
    // The lines of its changes, without the first (its name and place) and the details under each.
    const changes = entry.lines.slice(1).filter((line) => /^ {2}\S/.test(line)).map((line) => line.trim());
    if (!changes.length) continue;
    const anchor = lenses.find((each) => each.kind === 'operation' && each.name === entry.operation) ?? fragments.find((each) => each.in.has(entry.operation))?.lens;
    if (!anchor) continue;
    const lines = entry.note ? [...entry.lines, entry.note] : entry.lines;
    const shown = out.get(anchor) ?? [];
    shown.push(...changes.slice(0, 2).map((title): CostLens => ({ kind: 'cost', name: entry.operation, title, lines })));
    if (changes.length > 2) shown.push({ kind: 'more', name: entry.operation, title: `${changes.length - 2} more`, lines });
    out.set(anchor, shown);
  }
  // What the first stage does not count, once a line that shows a cost.
  for (const [anchor, shown] of out) {
    const note = entries.find((entry) => entry.partial && shown.some((cost) => cost.name === entry.operation))?.note;
    if (note) shown.push({ kind: 'note', name: anchor.name, title: note });
  }
  return out;
}
