/**
 * Source text as files hold it: a byte order mark read and written back.
 */
import { readFileSync } from 'node:fs';

/**
 * The rule for offsets: every offset the compiler gives out or takes (a diagnostic's range, a fix's edits, a read's
 * place, the offset `hoverAt` is asked at) is in a file's text as the TypeScript checker reads it, without a leading
 * byte order mark. Text that comes from anywhere else (read from disk, given by an editor or a bundler) goes through
 * `sourceText` before it meets those offsets, and what writes a file back with edits puts the mark back
 * (`withMarkOf`). This way round, not offsets in the text as on disk, because the checker's source files and every
 * position the compiler derives from them are already in that text: the few places that read text from elsewhere
 * convert, where the other rule would convert every offset given out and every one taken.
 */
export const BYTE_ORDER_MARK = '﻿';

/** Whether a text starts with a byte order mark. */
export function hasByteOrderMark(text: string): boolean {
  return text.charCodeAt(0) === 0xfeff;
}

/** A text without its leading byte order mark: the text the compiler's offsets are in. */
export function sourceText(text: string): string {
  return hasByteOrderMark(text) ? text.slice(1) : text;
}

/** A file's text without its leading byte order mark (throws as `readFileSync` does). */
export function readSourceText(file: string): string {
  return sourceText(readFileSync(file, 'utf8'));
}

/** `text` (in the compiler's offsets) to write back to a file that held `original`: with its mark if it had one. */
export function withMarkOf(original: string, text: string): string {
  return hasByteOrderMark(original) && !hasByteOrderMark(text) ? BYTE_ORDER_MARK + text : text;
}

/** 1-based line and column (UTF-16) of an offset. */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let start = 0;
  for (let index = text.indexOf('\n'); index !== -1 && index < offset; index = text.indexOf('\n', index + 1)) {
    line++;
    start = index + 1;
  }
  return { line, column: offset - start + 1 };
}
