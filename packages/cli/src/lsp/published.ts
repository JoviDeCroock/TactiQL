/**
 * What a project published for each file: each diagnostic as found (an entry, with its kind),
 * merged with what a stage finds, moved through each change of the open document before a stage
 * checks it again, as the protocol's diagnostics (to every open URI of the file), and its fix as a
 * code action while the files it edits are the text it was made for.
 */
import type { Document, ProjectHost } from './project.ts';
import { DiagnosticSeverity, type CodeAction, type LspDiagnostic, type Range, type TextDocumentEdit, type WorkspaceEdit } from './protocol.ts';
import { added, keyOf, merged, UNPARSABLE, type Kind } from './stages.ts';
import { applyEdit, editBetween, LineIndex, moveOffset, readText, textHash, touches, touchesLines, type Edit } from './text.ts';
import type { JobResult, WireDiagnostic } from './wire.ts';

export interface Entry {
  id: number;
  kind: Kind;
  wire: WireDiagnostic;
  /**
   * For one a `file` stage found: the modules it checked. The next one checks them again, so that
   * what one of them made true elsewhere (in a closed file) is found again, or cleared.
   */
  scope: readonly string[];
}

export interface Published {
  /** In the text of the open document, else in the text the checker had of the file. */
  entries: Entry[];
}

const SEVERITY = { error: DiagnosticSeverity.Error, warning: DiagnosticSeverity.Warning, note: DiagnosticSeverity.Information } as const;

/**
 * Entries of a file, moved through edits of its text in order (`before`, `text`: the text before
 * and after them): every offset each holds, its related locations in the file included. An entry
 * whose own range an edit changes is dropped: what it said was about text that is gone, and the
 * stage that found it says it again if it is still true. So is one of a kind the next stages find
 * again (`module`, `file`) when an edit is on the lines of its range: typing next to what it points
 * at (an argument added to the call it is about) can make it untrue. One of kind `project` stays
 * until the next whole check unless its own text changes.
 */
export function moveEntries(entries: readonly Entry[], path: string, edits: readonly Edit[], text: string, before: string): Entry[] {
  if (!edits.length) return [...entries];
  let moving = entries.map((entry) => ({ entry, diagnostic: entry.wire.diagnostic }));
  let current = before;
  for (const edit of edits) {
    moving = moving.filter(({ entry, diagnostic }) => !touches(edit, diagnostic.start, diagnostic.end) &&
      !(entry.kind !== 'project' && touchesLines(edit, current, diagnostic.start, diagnostic.end)));
    moving = moving.map(({ entry, diagnostic }) => {
      const related = diagnostic.related?.map((each) => (each.file === path ? { ...each, start: moveOffset(each.start, edit, 'start'), end: moveOffset(each.end, edit, 'end') } : each));
      return { entry, diagnostic: { ...diagnostic, start: moveOffset(diagnostic.start, edit, 'start'), end: moveOffset(diagnostic.end, edit, 'end'), ...(related ? { related } : {}) } };
    });
    current = applyEdit(current, edit);
  }
  const index = new LineIndex(text);
  return moving.map(({ entry, diagnostic }) => ({ ...entry, wire: { ...entry.wire, diagnostic, range: index.range(diagnostic.start, diagnostic.end), related: relatedIn(entry, diagnostic, path, index) } }));
}

/** An entry's related locations as published, those in `path` at the offsets `diagnostic` has now. */
function relatedIn(entry: Entry, diagnostic: Entry['wire']['diagnostic'], path: string, index: LineIndex): Entry['wire']['related'] {
  return entry.wire.related.map((each, at) => {
    const moved = diagnostic.related?.[at];
    return each.file === path && moved ? { ...each, range: index.range(moved.start, moved.end) } : each;
  });
}

/**
 * Entries of another file, whose related locations in `path` move through edits of its text (as
 * `moveEntries`; an edit of a related location does not drop the entry). Undefined: none is there.
 */
export function moveRelated(entries: readonly Entry[], path: string, edits: readonly Edit[], text: string): Entry[] | undefined {
  if (!edits.length || !entries.some((entry) => entry.wire.diagnostic.related?.some((each) => each.file === path))) return undefined;
  const index = new LineIndex(text);
  return entries.map((entry) => {
    if (!entry.wire.diagnostic.related?.some((each) => each.file === path)) return entry;
    let diagnostic = entry.wire.diagnostic;
    for (const edit of edits) {
      diagnostic = { ...diagnostic, related: diagnostic.related!.map((each) => (each.file === path ? { ...each, start: moveOffset(each.start, edit, 'start'), end: moveOffset(each.end, edit, 'end') } : each)) };
    }
    return { ...entry, wire: { ...entry.wire, diagnostic, related: relatedIn(entry, diagnostic, path, index) } };
  });
}

/** A diagnostic as published; `say`: its text with the commands it names as the project runs them (`runnable`). */
export function lspDiagnostic(entry: Entry, uriOf: (path: string) => string, say: (text: string) => string): LspDiagnostic {
  const { diagnostic, range, related } = entry.wire;
  return {
    range,
    severity: SEVERITY[diagnostic.severity],
    code: diagnostic.code,
    source: 'tactiql',
    message: say(diagnostic.help ? `${diagnostic.message}\n\n${diagnostic.help}` : diagnostic.message),
    ...(related.length ? { relatedInformation: related.map((each) => ({ location: { uri: uriOf(each.file), range: each.range }, message: say(each.message) })) } : {}),
    data: { id: entry.id },
  };
}


/**
 * The fixes of a document's diagnostics at a range (or named by id), as code actions. `versionOf`:
 * the version of an open document (null: not open); `textOf`: a file's text now (the open
 * document's, else the disk's); `say`: as for `lspDiagnostic`; `documentChanges`: what the client takes.
 */
export function codeActionsOf(entries: readonly Entry[], range: Range, ids: ReadonlySet<number>, versionOf: (file: string) => number | null,
textOf: (file: string) => string | undefined, uriOf: (path: string) => string, say: (text: string) => string, documentChanges: boolean): CodeAction[] {
  const actions: CodeAction[] = [];
  const seen = new Set<string>();
  const hashes = new Map<string, string>();
  const hashOf = (file: string) => {
    let hash = hashes.get(file);
    if (hash === undefined) hashes.set(file, (hash = textHash(textOf(file) ?? '')));
    return hash;
  };
  for (const entry of entries) {
    const { wire } = entry;
    if (!wire.edits.length || !wire.diagnostic.fix) continue;
    if (!ids.has(entry.id) && !overlaps(wire.range, range)) continue;
    // Made for the text the checker had: a file it edits (open or not) that is other text now gets no edit.
    if (Object.entries(wire.texts).some(([file, hash]) => hashOf(file) !== hash)) continue;
    const key = JSON.stringify(wire.edits);
    if (seen.has(key)) continue;
    seen.add(key);
    const byFile = new Map<string, TextDocumentEdit>();
    for (const edit of wire.edits) {
      let change = byFile.get(edit.file);
      if (!change) byFile.set(edit.file, (change = { textDocument: { uri: uriOf(edit.file), version: versionOf(edit.file) }, edits: [] }));
      change.edits.push({ range: edit.range, newText: edit.text });
    }
    const edit: WorkspaceEdit = documentChanges
      ? { documentChanges: [...byFile.values()] }
      : { changes: Object.fromEntries([...byFile.values()].map((change) => [change.textDocument.uri, change.edits])) };
    actions.push({ title: say(wire.diagnostic.fix.description), kind: 'quickfix', diagnostics: [lspDiagnostic(entry, uriOf, say)], isPreferred: true, edit });
  }
  return actions;
}

const before = (a: { line: number; character: number }, b: { line: number; character: number }) =>
  a.line < b.line || (a.line === b.line && a.character < b.character);

/** Whether two ranges share a position (touching counts: a cursor at the end of a squiggle). */
function overlaps(a: Range, b: Range): boolean {
  return !before(a.end, b.start) && !before(b.end, a.start);
}

let nextEntry = 1;

/** What a project published, by file, and what it publishes next. */
export class PublishedFiles {
  private readonly files = new Map<string, Published>();
  /** Files whose related locations in an edited document moved since they were published. */
  private readonly moved = new Set<string>();
  /** Documents not checked whose text differs from the one that is: cleared once, then sent nothing. */
  private readonly silenced = new WeakSet<Document>();
  private readonly host: ProjectHost;
  /** The document each path is checked as, and every open document of each path by URI (the project's). */
  private readonly documents: ReadonlyMap<string, Document>;
  private readonly opened: ReadonlyMap<string, ReadonlyMap<string, Document>>;
  private readonly say: (text: string) => string;

  constructor(host: ProjectHost, documents: ReadonlyMap<string, Document>, opened: ReadonlyMap<string, ReadonlyMap<string, Document>>, say: (text: string) => string) {
    this.host = host;
    this.documents = documents;
    this.opened = opened;
    this.say = say;
  }

  readonly uriOf = (path: string): string => this.documents.get(path)?.uri ?? this.host.uriOf(path);

  has(path: string): boolean {
    return this.files.has(path);
  }

  /**
   * What is published of a file moves through edits of its open document (`before`, `text`: the
   * text before and after them), and so do related locations in it of other files, which are
   * published again with the next stage's result.
   */
  move(path: string, edits: readonly Edit[], text: string, before: string): void {
    const published = this.files.get(path);
    if (published) published.entries = moveEntries(published.entries, path, edits, text, before);
    for (const [other, state] of this.files) {
      if (other === path) continue;
      const moved = moveRelated(state.entries, path, edits, text);
      if (!moved) continue;
      state.entries = moved;
      this.moved.add(other);
    }
  }

  /** A document is the one its path is checked as now: what is published of the path moves from `base`, the text it is in. */
  activated(document: Document, base: string): void {
    this.silenced.delete(document);
    const published = this.files.get(document.path);
    const edit = published && editBetween(base, document.text);
    if (published && edit) published.entries = moveEntries(published.entries, document.path, [edit], document.text, base);
  }

  /**
   * What a `file` stage checks besides the files changed and the open documents: every file with a
   * diagnostic of kind `file`, with the modules of the stage that found it (see `Entry.scope`).
   */
  fileScope(): Set<string> {
    const set = new Set<string>();
    for (const [path, state] of this.files) {
      for (const entry of state.entries) {
        if (entry.kind !== 'file') continue;
        set.add(path);
        for (const file of entry.scope) set.add(file);
      }
    }
    return set;
  }

  /** Publishes what a job found (merged with what it cannot know, see stages.ts); returns the URIs published. */
  publish(result: JobResult): string[] {
    const byFile = new Map<string, WireDiagnostic[]>();
    for (const wire of result.diagnostics) {
      const list = byFile.get(wire.diagnostic.file);
      if (list) list.push(wire);
      else byFile.set(wire.diagnostic.file, [wire]);
    }
    const covered = new Set(result.covered);
    if (result.stage === 'full') for (const path of [...byFile.keys(), ...this.files.keys()]) covered.add(path);
    // A file stage's own modules: what it finds in a file it did not check is added there, nothing cleared.
    const scope = result.stage === 'file' ? result.covered : [];
    const key = (entry: Entry) => keyOf(entry.wire.diagnostic);
    const uris: string[] = [];
    // No module of the project (a buffer that ended before it was saved): nothing of it is known.
    for (const path of result.outside) {
      if (covered.has(path) || !this.files.delete(path)) continue;
      this.host.publish(this.uriOf(path), this.documents.get(path)?.version, []);
      uris.push(this.uriOf(path));
    }
    for (const path of covered) {
      const document = this.documents.get(path);
      const found = byFile.get(path) ?? [];
      // While an open module does not parse, what it had stays: the editor's TypeScript says where it does not.
      if (document && found.some((wire) => wire.diagnostic.code === UNPARSABLE)) continue;
      const previous = this.current(path);
      const entries = merged(previous, found.map((wire) => entryOf(wire, result.stage === 'full' ? [path, ...result.scope] : scope)), result.stage, key);
      if (!entries.length && !this.files.has(path) && !document) continue;
      this.files.set(path, { entries });
      uris.push(...this.publishFile(path, entries));
    }
    if (result.stage === 'file') {
      for (const [path, found] of byFile) {
        if (covered.has(path) || result.outside.includes(path)) continue;
        const previous = this.current(path);
        const entries = added(previous, found.map((wire) => entryOf(wire, scope)), key);
        if (entries.length === previous.length) continue;
        this.files.set(path, { entries });
        uris.push(...this.publishFile(path, entries));
      }
    }
    // Related locations that moved with an edit of another document, in files this stage did not publish.
    for (const path of this.moved) {
      const published = this.files.get(path);
      if (published && !uris.includes(this.uriOf(path))) uris.push(...this.publishFile(path, published.entries));
    }
    this.moved.clear();
    return uris;
  }

  /**
   * The fixes of the diagnostics at a range of a file, as code actions: of a module open, the
   * document its file is checked as; else a file it publishes for, open or not (an operations
   * snapshot, whose fix the problems list offers without opening it).
   */
  codeActions(path: string, document: Document | undefined, range: Range, ids: ReadonlySet<number>): CodeAction[] {
    if (this.documents.has(path) && this.documents.get(path) !== document) return [];
    const open = (file: string) => this.documents.get(file) ?? this.host.openDocument(file);
    const versionOf = (file: string) => open(file)?.version ?? null;
    const textOf = (file: string) => {
      const found = open(file);
      return found ? found.text : readText(file);
    };
    return codeActionsOf(this.current(path), range, ids, versionOf, textOf, this.uriOf, this.say, this.host.documentChanges);
  }

  /** Publishes every file again as it is (its messages written anew, see `say`). */
  republish(): void {
    for (const [path, { entries }] of this.files) this.publishFile(path, entries);
  }

  /** Clears what was published, under every open URI of each file. */
  clear(): void {
    for (const path of this.files.keys()) {
      this.host.publish(this.uriOf(path), undefined, []);
      for (const other of this.opened.get(path)?.values() ?? []) if (other !== this.documents.get(path)) this.host.publish(other.uri, undefined, []);
    }
    this.files.clear();
  }

  /** What is published of a file, in the text of its open document. */
  private current(path: string): Entry[] {
    return this.files.get(path)?.entries ?? [];
  }

  /**
   * Publishes a file's entries, under the open document's version if it is open; to another URI
   * of the file the same, while its text is the same, else nothing once cleared. Returns the URIs.
   */
  private publishFile(path: string, entries: readonly Entry[]): string[] {
    const document = this.documents.get(path);
    const diagnostics = entries.map((entry) => lspDiagnostic(entry, this.uriOf, this.say));
    const uris = [document?.uri ?? this.host.uriOf(path)];
    this.host.publish(uris[0]!, document?.version, diagnostics);
    for (const other of this.opened.get(path)?.values() ?? []) {
      if (other === document) continue;
      if (other.text === document?.text) {
        this.silenced.delete(other);
        this.host.publish(other.uri, other.version, diagnostics);
      } else if (!this.silenced.has(other)) {
        this.silenced.add(other);
        this.host.publish(other.uri, other.version, []);
      } else {
        continue;
      }
      uris.push(other.uri);
    }
    return uris;
  }
}

function entryOf(wire: WireDiagnostic, scope: readonly string[]): Entry {
  return { id: nextEntry++, kind: wire.kind, wire, scope: wire.kind === 'file' ? scope : [] };
}
