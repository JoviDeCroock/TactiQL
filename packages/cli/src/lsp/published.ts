/**
 * What a project published for a file: each diagnostic as found (an entry, with its kind), moved
 * through each change of the open document before a stage checks it again, as the protocol's
 * diagnostics, and its fix as a code action while the files it edits are the text it was made for.
 */
import { DiagnosticSeverity, type CodeAction, type LspDiagnostic, type Range, type TextDocumentEdit, type WorkspaceEdit } from './protocol.ts';
import type { Kind } from './stages.ts';
import { LineIndex, moveOffset, textHash, touches, type Edit } from './text.ts';
import type { WireDiagnostic } from './wire.ts';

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
 * Entries of a file, moved through edits of its text in order (`text`: the text after them):
 * every offset each holds, its related locations in the file included. An entry whose own range
 * an edit changes is dropped: what it said was about text that is gone, and the stage that found
 * it says it again if it is still true.
 */
export function moveEntries(entries: readonly Entry[], path: string, edits: readonly Edit[], text: string): Entry[] {
  if (!edits.length) return [...entries];
  const index = new LineIndex(text);
  return entries.flatMap((entry): Entry[] => {
    let diagnostic = entry.wire.diagnostic;
    for (const edit of edits) {
      if (touches(edit, diagnostic.start, diagnostic.end)) return [];
      const related = diagnostic.related?.map((each) => (each.file === path ? { ...each, start: moveOffset(each.start, edit, 'start'), end: moveOffset(each.end, edit, 'end') } : each));
      diagnostic = { ...diagnostic, start: moveOffset(diagnostic.start, edit, 'start'), end: moveOffset(diagnostic.end, edit, 'end'), ...(related ? { related } : {}) };
    }
    const related = entry.wire.related.map((each, at) => {
      const moved = diagnostic.related?.[at];
      return each.file === path && moved ? { ...each, range: index.range(moved.start, moved.end) } : each;
    });
    return [{ ...entry, wire: { ...entry.wire, diagnostic, range: index.range(diagnostic.start, diagnostic.end), related } }];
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
