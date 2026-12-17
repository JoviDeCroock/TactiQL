/**
 * What a project published for a file: each diagnostic as found (an entry, with its kind and the
 * versions of the documents its fix edits), moved along when the open document changes before a
 * stage checks it again, as the protocol's diagnostics, and its fix as a code action.
 */
import { DiagnosticSeverity, type CodeAction, type LspDiagnostic, type Range, type TextDocumentEdit, type WorkspaceEdit } from './protocol.ts';
import type { Kind } from './stages.ts';
import { LineIndex, offsetMapper } from './text.ts';
import type { WireDiagnostic } from './wire.ts';

export interface Entry {
  id: number;
  kind: Kind;
  wire: WireDiagnostic;
  /** Moved to a newer text than the one it was found in: its fix is not offered. */
  moved: boolean;
  /** The version of each open document its fix edits, when it was found. */
  versions: Map<string, number | null>;
  /**
   * For one a `file` stage found: the modules it checked. The next one checks them again, so that
   * what one of them made true elsewhere (in a closed file) is found again, or cleared.
   */
  scope: readonly string[];
}

export interface Published {
  /** The text of an open document the entries' offsets are in (undefined: the file on disk). */
  base: string | undefined;
  entries: Entry[];
}

const SEVERITY = { error: DiagnosticSeverity.Error, warning: DiagnosticSeverity.Warning, note: DiagnosticSeverity.Information } as const;

/** What is published of a file, its offsets moved to the open document's text (`text`) when it changed since. */
export function currentEntries(state: Published, path: string, text: string | undefined): Entry[] {
if (text === undefined || state.base === undefined || state.base === text) return state.entries;
const move = offsetMapper(state.base, text);
const index = new LineIndex(text);
  state.entries = state.entries.map((entry): Entry => {
    // Every offset it holds moves, and is kept as moved: the next move starts from there.
    const offsets = entry.wire.diagnostic.related?.map((each) => (each.file === path ? { ...each, start: move(each.start, 'start'), end: move(each.end, 'end') } : each));
    const diagnostic = { ...entry.wire.diagnostic, start: move(entry.wire.diagnostic.start, 'start'), end: move(entry.wire.diagnostic.end, 'end'), ...(offsets ? { related: offsets } : {}) };
    const related = entry.wire.related.map((each, at) => {
      const moved = offsets?.[at];
      return each.file === path && moved ? { ...each, range: index.range(moved.start, moved.end) } : each;
    });
    const moved = { ...entry.wire, diagnostic, range: index.range(diagnostic.start, diagnostic.end), related };
    return { ...entry, wire: moved, moved: true };
  });
  state.base = text;
  return state.entries;
}

export function lspDiagnostic(entry: Entry, uriOf: (path: string) => string): LspDiagnostic {
  const { diagnostic, range, related } = entry.wire;
  return {
    range,
    severity: SEVERITY[diagnostic.severity],
    code: diagnostic.code,
    source: 'tactiql',
    message: diagnostic.help ? `${diagnostic.message}\n\n${diagnostic.help}` : diagnostic.message,
    ...(related.length ? { relatedInformation: related.map((each) => ({ location: { uri: uriOf(each.file), range: each.range }, message: each.message })) } : {}),
    data: { id: entry.id },
  };
}


/**
 * The fixes of a document's diagnostics at a range (or named by id), as code actions. `versionOf`:
 * the version of an open document (null: not open); `documentChanges`: what the client takes.
 */
export function codeActionsOf(entries: readonly Entry[], range: Range, ids: ReadonlySet<number>, versionOf: (file: string) => number | null,
uriOf: (path: string) => string, documentChanges: boolean): CodeAction[] {
  const actions: CodeAction[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const { wire } = entry;
    if (!wire.edits.length || entry.moved || !wire.diagnostic.fix) continue;
    if (!ids.has(entry.id) && !overlaps(wire.range, range)) continue;
    // Made for the text as it was: a document it edits that changed since (or closed) gets no edit.
    if ([...entry.versions].some(([file, version]) => versionOf(file) !== version)) continue;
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
    actions.push({ title: wire.diagnostic.fix.description, kind: 'quickfix', diagnostics: [lspDiagnostic(entry, uriOf)], isPreferred: true, edit });
  }
  return actions;
}

const before = (a: { line: number; character: number }, b: { line: number; character: number }) =>
  a.line < b.line || (a.line === b.line && a.character < b.character);

/** Whether two ranges share a position (touching counts: a cursor at the end of a squiggle). */
function overlaps(a: Range, b: Range): boolean {
  return !before(a.end, b.start) && !before(b.end, a.start);
}
