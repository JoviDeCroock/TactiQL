/**
 * Positions in a document as the language server protocol counts them: zero-based lines ended by
 * `\n`, `\r\n` or `\r`, and characters in UTF-16 code units (a JavaScript string's own), which is
 * also how the compiler counts its offsets. Every position is computed against the exact text
 * that was checked.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

/** One change of `textDocument/didChange`: a range replaced, or the whole text. */
export interface ContentChange {
  range?: Range | undefined;
  text: string;
}

/** Where each line of a text starts, to turn offsets into positions and back. */
export class LineIndex {
  readonly text: string;
  private readonly starts: number[];

  constructor(text: string) {
    this.text = text;
    this.starts = [0];
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code === 13 /* \r */) {
        if (text.charCodeAt(index + 1) === 10) index++;
        this.starts.push(index + 1);
      } else if (code === 10 /* \n */) {
        this.starts.push(index + 1);
      }
    }
  }

  position(offset: number): Position {
    const at = Math.max(0, Math.min(offset, this.text.length));
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle]! <= at) low = middle;
      else high = middle - 1;
    }
    return { line: low, character: at - this.starts[low]! };
  }

  range(start: number, end: number): Range {
    return { start: this.position(start), end: this.position(Math.max(start, end)) };
  }

  /** The offset of a position; a character past the end of its line is the end of the line (as the protocol says). */
  offset(position: Position): number {
    if (position.line < 0) return 0;
    if (position.line >= this.starts.length) return this.text.length;
    const start = this.starts[position.line]!;
    let end = position.line + 1 < this.starts.length ? this.starts[position.line + 1]! : this.text.length;
    // The line's own text, without its line ending.
    if (end > start && this.text.charCodeAt(end - 1) === 10) end--;
    if (end > start && this.text.charCodeAt(end - 1) === 13) end--;
    return Math.min(start + Math.max(0, position.character), end);
  }
}

/** What a fix is checked against before it is offered: the text of a file it edits, hashed. */
export function textHash(text: string): string {
  return createHash('sha1').update(text).digest('base64');
}

/** One replacement in a text: `[start, end)` of the text before it became `text` (`length` code units). */
export interface Edit {
  start: number;
  end: number;
  length: number;
  text: string;
}

/** What one text became of another, as one edit: the part between their longest common start and end (undefined: the same). */
export function editBetween(before: string, after: string): Edit | undefined {
  if (before === after) return undefined;
  const shorter = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shorter && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (suffix < shorter - prefix && before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)) suffix++;
  return { start: prefix, end: before.length - suffix, length: after.length - prefix - suffix, text: after.slice(prefix, after.length - suffix) };
}

/**
 * A document's text after the changes of one `didChange`, in order, and the edit each made, in
 * the text before it. A change of the whole text is the part it differs in.
 */
export function applyChanges(text: string, changes: readonly ContentChange[]): { text: string; edits: Edit[] } {
  let out = text;
  const edits: Edit[] = [];
  for (const change of changes) {
    if (!change.range) {
      const edit = editBetween(out, change.text);
      if (edit) edits.push(edit);
      out = change.text;
      continue;
    }
    const index = new LineIndex(out);
    const start = index.offset(change.range.start);
    const end = Math.max(start, index.offset(change.range.end));
    edits.push({ start, end, length: change.text.length, text: change.text });
    out = out.slice(0, start) + change.text + out.slice(end);
  }
  return { text: out, edits };
}

/**
 * Where an offset of the text before an edit is after it, for what a stage found before the
 * edit: before the edit it keeps its place, after it moves by what the edit added; inside the
 * replaced part it goes to the edit's start (`'start'`) or the end of what replaced it (`'end'`).
 * An end at the point of an insertion stays: typing just after a range does not make it longer.
 */
export function moveOffset(offset: number, edit: Edit, side: 'start' | 'end'): number {
  const delta = edit.length - (edit.end - edit.start);
  if (side === 'end' ? offset <= edit.start : offset < edit.start) return offset;
  if (offset >= edit.end) return offset + delta;
  return side === 'start' ? edit.start : edit.start + edit.length;
}

/**
 * Whether an edit changes the text of `[start, end)`: it replaces some of it, or inserts strictly
 * inside it. Typing just before or just after a range leaves its text as it was.
 */
export function touches(edit: Edit, start: number, end: number): boolean {
  return edit.start === edit.end ? start < edit.start && edit.start < end : edit.start < end && start < edit.end;
}

/**
 * Whether an edit changes the lines `[start, end)` is on: it replaces or inserts anything from the
 * start of the first to the end of the last (`text`: the text before the edit). Typing next to a
 * range on its line can change what it says (an argument added after a call it points at).
 */
export function touchesLines(edit: Edit, text: string, start: number, end: number): boolean {
  const lineStart = Math.max(text.lastIndexOf('\n', start - 1), text.lastIndexOf('\r', start - 1)) + 1;
  const ends = [text.indexOf('\n', end), text.indexOf('\r', end)].filter((at) => at >= 0);
  const lineEnd = ends.length ? Math.min(...ends) : text.length;
  return edit.start <= lineEnd && edit.end >= lineStart;
}

/** A text after an edit. */
export function applyEdit(text: string, edit: Edit): string {
  return text.slice(0, edit.start) + edit.text + text.slice(edit.end);
}

/** A file's text on disk (undefined: not there, or not readable). */
export function readText(path: string): string | undefined {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}
