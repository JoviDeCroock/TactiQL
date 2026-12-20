/**
 * The messages between the server and the worker thread that owns a project's compiler, and
 * diagnostics as the worker sends them: the compiler's, with every offset also as a range in the
 * text the checker had (the server may no longer hold that text, for a file it never opened).
 */
import { readFileSync } from 'node:fs';
import { BYTE_ORDER_MARK, hasByteOrderMark, type Diagnostic } from '@tactiql/compiler';
import type { Kind, Stage } from './stages.ts';
import { LineIndex, textHash, type Position, type Range } from './text.ts';

export interface Job {
  type: 'job';
  stage: Stage;
  /** For `module` and `file`: the modules to check; for `full`, the open documents (what a `file` stage checks). */
  files: string[];
  /** Which state of the open documents the job checks: a result for an older one is dropped. */
  generation: number;
  /** Changes since the last job: the compiler's `update`. */
  overlay: Record<string, string>;
  /**
   * The text of each open document the checker reads as the file: a file written with no watched
   * change since the checker last read it (a save before its change was checked, a document opened
   * and saved at once) is read again first, so that the job checks what the document says.
   */
  asOnDisk: Record<string, string>;
  restored: string[];
  changed: string[];
  created: string[];
  deleted: string[];
  /**
   * For tests (`tactiql/release` with `fail`): the job throws this before it changes anything, as
   * an update the compiler rolls back does, and its checker does not end.
   */
  fail?: string;
}

export interface WireEdit {
  file: string;
  range: Range;
  text: string;
}

export interface WireDiagnostic {
  kind: Kind;
  diagnostic: Diagnostic;
  range: Range;
  related: { file: string; range: Range; message: string }[];
  edits: WireEdit[];
  /** Of each file its fix edits, the text the checker had, hashed (`textHash`): the fix is offered only while the file is that text. */
  texts: Record<string, string>;
}

export interface JobResult {
  type: 'result';
  stage: Stage;
  generation: number;
  /** The modules checked, as the project names them; a file that is no module of the project is in `outside`. */
  covered: string[];
  outside: string[];
  /** Of a `full` stage: the open modules a diagnostic of kind `file` was found again by checking (its entries' scope). */
  scope: string[];
  /** A module of the project changed on disk, was created or deleted (a watched change): what any file reports may be other now. */
  projectChanged: boolean;
  diagnostics: WireDiagnostic[];
  ms: number;
  /** Its check stopped because the server had newer text (see `runJob`): it has no diagnostics. */
  cancelled?: boolean;
}

export interface Ready {
  type: 'ready';
  backend: string;
  checkerPid: number | undefined;
  /** The files that make the project what it is (config, schema, tsconfigs): a change starts it again. */
  watched: string[];
  /** The generated files, which the compiler has from memory. */
  generated: string[];
  /** Those on disk that are not what codegen writes now, or missing: the editor's TypeScript reads other types there. */
  stale: string[];
  /** The operations snapshot's file, when the project keeps one: a change of it is checked by the whole check. */
  snapshot: string | undefined;
}

/** A place in a file, as a range in its text as the editor has it. */
export interface Place {
  file: string;
  range: Range;
}

/**
 * A lens of a module: one of `lensesIn` (`lens`, its title as the compiler gives it), or after it on its line, what an
 * edit of the module costs an operation there (`editCost`): one of its first two change lines (`cost`), how many more
 * (`more`), or what the first stage does not count yet (`note`). A cost's `lines` are all its entry says, unshortened.
 */
export interface WireLens {
  kind: 'lens' | 'cost' | 'more' | 'note';
  /** The lens's operation or fragment; a cost's operation. */
  name: string;
  title: string;
  range: Range;
  /** A lens whose second stage says more (a fragment's operations, a mutation's `after`): the editor resolves it. */
  resolvable: boolean;
  lines?: string[];
}

/** An inlay hint after a list read (`listHintsIn`), its label and tooltip as the compiler gives them. */
export interface WireHint {
  position: Position;
  label: string;
  tooltip: string;
}

/** What an editor asks about an open document, and what the worker answers each (undefined: nothing there). */
export interface Questions {
  /** `hoverAt`: what the read at the position fetches. */
  hover: { ask: { position: Position }; answer: { markdown: string; range: Range } };
  /** `readsAt`: every read of the field there, the generated members of its fields first with `declaration` (`generatedMember`). */
  references: { ask: { position: Position; declaration: boolean }; answer: Place[] };
  /**
   * `lensesIn`, the first stage; with `cost`, after each lens the costs of its operations against the base's snapshot
   * text (`editCost`): the first stage, or the second while the compiler holds its whole check.
   */
  lenses: { ask: { cost?: { base: string } }; answer: WireLens[] };
  /** `resolveLens`: one lens's second stage. */
  lens: { ask: { name: string }; answer: WireLens };
  /** `schemaAt`: the line of the schema file that defines the field there; none for a schema read from an introspection result. */
  definition: { ask: { position: Position }; answer: Place[] };
  /** `listHintsIn`, for a range of the document. */
  hints: { ask: { range: Range }; answer: WireHint[] };
}

export type QuestionKind = keyof Questions;

/**
 * A question asked of the worker about an open document's `text` (as the editor has it: a byte
 * order mark, CR LF line ends): answered only while the compiler holds that text.
 */
export type QuestionAsk = {
  [K in QuestionKind]: { type: 'question'; id: number; kind: K; file: string; text: string } & Questions[K]['ask'];
}[QuestionKind];

export interface QuestionAnswer {
  type: 'answer';
  id: number;
  /** Undefined: nothing there, or the compiler holds other text. */
  answer: Questions[QuestionKind]['answer'] | undefined;
  ms: number;
}

export type FromWorker =
  | Ready
  | JobResult
  | QuestionAnswer
  | { type: 'failed'; message: string }
  | { type: 'error'; message: string; generation: number; stage: Stage; ended: boolean }
  | { type: 'closed'; watchdogs: number; timers: number };

export type ToWorker = Job | QuestionAsk | { type: 'close' };

/**
 * Places in the text the editor has, of offsets the compiler gives, each file's text read once (the
 * checker's, else the disk's). The compiler's offsets are in a file's text without its byte order
 * mark (see the compiler's `sourceText`); where the text the editor and the disk have starts with
 * one (`marked`, or the disk's text read here), they are moved into the text with it.
 */
export function placesOf(textOf: (file: string) => string | undefined, marked: (file: string) => boolean = () => false) {
  const texts = new Map<string, { index: LineIndex; hash: string | undefined; text: string; shift: number }>();
  const read = (file: string) => {
    let found = texts.get(file);
    if (!found) {
      let text = textOf(file);
      let shift = 0;
      if (text === undefined) {
        try {
          text = readFileSync(file, 'utf8');
        } catch {
          text = '';
        }
        if (hasByteOrderMark(text)) shift = 1;
      } else if (marked(file)) {
        text = BYTE_ORDER_MARK + text;
        shift = 1;
      }
      texts.set(file, (found = { index: new LineIndex(text), hash: undefined, text, shift }));
    }
    return found;
  };
  return {
    /** An offset of the compiler's, in the text with the mark. */
    at: (file: string, offset: number) => offset + read(file).shift,
    /** The lines of the text with the mark. */
    index: (file: string) => read(file).index,
    /** A range of offsets of the compiler's. */
    range: (file: string, start: number, end: number) => {
      const { index, shift } = read(file);
      return index.range(start + shift, end + shift);
    },
    hash: (file: string) => {
      const found = read(file);
      return (found.hash ??= textHash(found.text));
    },
  };
}

/** The worker's side: ranges for one result's diagnostics, in the text the editor has (`placesOf`). */
export function wireOf(textOf: (file: string) => string | undefined, marked: (file: string) => boolean = () => false) {
  const { at, index, hash } = placesOf(textOf, marked);
  return (found: Diagnostic, kind: Kind): WireDiagnostic => {
    // Offsets in the text the editor has.
    const diagnostic: Diagnostic = {
      ...found,
      start: at(found.file, found.start),
      end: at(found.file, found.end),
      ...(found.related ? { related: found.related.map((each) => ({ ...each, start: at(each.file, each.start), end: at(each.file, each.end) })) } : {}),
      ...(found.fix ? { fix: { ...found.fix, edits: found.fix.edits.map((edit) => ({ ...edit, start: at(edit.file, edit.start), end: at(edit.file, edit.end) })) } } : {}),
    };
    return {
      kind,
      diagnostic,
      range: index(diagnostic.file).range(diagnostic.start, diagnostic.end),
      related: (diagnostic.related ?? []).map((related) => ({ file: related.file, message: related.message, range: index(related.file).range(related.start, related.end) })),
      edits: (diagnostic.fix?.edits ?? []).map((edit) => ({ file: edit.file, text: edit.text, range: index(edit.file).range(edit.start, edit.end) })),
      texts: Object.fromEntries([...new Set((diagnostic.fix?.edits ?? []).map((edit) => edit.file))].map((file) => [file, hash(file)])),
    };
  };
}

/** Whether a file on disk starts with a byte order mark. */
export function markedOnDisk(file: string): boolean {
  try {
    const head = readFileSync(file).subarray(0, 3);
    return head.length === 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
  } catch {
    return false;
  }
}
