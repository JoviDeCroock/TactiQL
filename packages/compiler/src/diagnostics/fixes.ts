/**
 * Applying the machine fixes of diagnostics (`fix.edits`), as `tactiql check --fix` does.
 * Edits of one file are applied from the last to the first. A fix whose edits overlap an
 * edit of a fix already taken in this round is left for the next round: after the files are
 * written and checked again, it is reported again at its new offsets (two names taken off
 * one `const { fetch, preload } = api` are two fixes that both edit that line).
 */
import type { Diagnostic, Fix, TextEdit } from './diagnostics.ts';
import { sourceText, withMarkOf } from '../shared/source-text.ts';

export interface FixedFile {
  file: string;
  text: string;
  /** The fixes applied to this file, or with an edit in it. */
  fixes: { code: string; line: number; column: number; file: string; description: string }[];
}

/**
 * The files the fixes of `diagnostics` change, with their new text; `read` gives a file's text as it is (on disk):
 * the edits are applied to it without its byte order mark, which the new text keeps (see source-text.ts).
 */
export function applyFixes(diagnostics: readonly Diagnostic[], read: (file: string) => string): FixedFile[] {
  const taken: TextEdit[] = [];
  const chosen: { diagnostic: Diagnostic; fix: Fix }[] = [];
  // Two edits overlap when their ranges share text, or start at one offset (which goes first is unknown).
  const overlaps = (a: TextEdit, b: TextEdit) => a.file === b.file && (a.start < b.end && b.start < a.end || a.start === b.start);
  const seen = new Set<string>();
  for (const diagnostic of diagnostics) {
    const fix = diagnostic.fix;
    if (!fix?.edits.length) continue;
    // The same fix reported twice (a value read by two queries) is applied once.
    const key = JSON.stringify(fix.edits);
    if (seen.has(key)) continue;
    if (fix.edits.some((edit) => taken.some((other) => overlaps(edit, other)))) continue;
    seen.add(key);
    taken.push(...fix.edits);
    chosen.push({ diagnostic, fix });
  }
  const files = new Map<string, FixedFile>();
  for (const { diagnostic, fix } of chosen) {
    for (const file of new Set(fix.edits.map((edit) => edit.file))) {
      const entry = files.get(file) ?? { file, text: '', fixes: [] };
      entry.fixes.push({ code: diagnostic.code, line: diagnostic.line, column: diagnostic.column, file: diagnostic.file, description: fix.description });
      files.set(file, entry);
    }
  }
  for (const entry of files.values()) {
    const edits = taken.filter((edit) => edit.file === entry.file).sort((a, b) => b.start - a.start || b.end - a.end);
    const original = read(entry.file);
    entry.text = withMarkOf(original, edits.reduce((out, edit) => out.slice(0, edit.start) + edit.text + out.slice(edit.end), sourceText(original)));
  }
  return [...files.values()];
}
