/**
 * Positions in a document as the language server protocol counts them: zero-based lines ended by
 * `\n`, `\r\n` or `\r`, and characters in UTF-16 code units (a JavaScript string's own), which is
 * also how the compiler counts its offsets. Every position is computed against the exact text
 * that was checked.
 */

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

/** A document's text after the changes of one `didChange`, in order. */
export function applyChanges(text: string, changes: readonly ContentChange[]): string {
  let out = text;
  for (const change of changes) {
    if (!change.range) {
      out = change.text;
      continue;
    }
    const index = new LineIndex(out);
    const start = index.offset(change.range.start);
    const end = Math.max(start, index.offset(change.range.end));
    out = out.slice(0, start) + change.text + out.slice(end);
  }
  return out;
}

/**
 * Moves offsets of one text to the text it became: what is before or after the part that
 * changed (the longest common start and end) keeps its place; an offset inside the changed part
 * goes to its start (`'start'`) or its end (`'end'`). For diagnostics kept from an earlier stage
 * while a later one runs.
 */
export function offsetMapper(before: string, after: string): (offset: number, side: 'start' | 'end') => number {
  if (before === after) return (offset) => offset;
  const shorter = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shorter && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (suffix < shorter - prefix && before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)) suffix++;
  const changedEnd = before.length - suffix;
  const delta = after.length - before.length;
  return (offset, side) => {
    if (offset <= prefix) return offset;
    if (offset >= changedEnd) return offset + delta;
    return side === 'start' ? prefix : after.length - suffix;
  };
}
