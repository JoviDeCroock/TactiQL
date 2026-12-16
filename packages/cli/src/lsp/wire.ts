/**
 * The messages between the server and the worker thread that owns a project's compiler, and
 * diagnostics as the worker sends them: the compiler's, with every offset also as a range in the
 * text the checker had (the server may no longer hold that text, for a file it never opened).
 */
import { readFileSync } from 'node:fs';
import type { Diagnostic } from '@tactiql/compiler';
import type { Kind, Stage } from './stages.ts';
import { LineIndex, type Range } from './text.ts';

export interface Job {
  type: 'job';
  stage: Stage;
  /** For `module` and `file`: the modules to check. */
  files: string[];
  /** Which state of the open documents the job checks: a result for an older one is dropped. */
  generation: number;
  /** Changes since the last job: the compiler's `update`. */
  overlay: Record<string, string>;
  restored: string[];
  changed: string[];
  created: string[];
  deleted: string[];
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
}

export interface JobResult {
  type: 'result';
  stage: Stage;
  generation: number;
  /** The modules checked, as the project names them; a file that is no module of the project is in `outside`. */
  covered: string[];
  outside: string[];
  diagnostics: WireDiagnostic[];
  ms: number;
}

export interface Ready {
  type: 'ready';
  backend: string;
  checkerPid: number | undefined;
  /** The files that make the project what it is (config, schema, tsconfigs): a change starts it again. */
  watched: string[];
  /** The generated files, which the compiler has from memory. */
  generated: string[];
}

export type FromWorker =
  | Ready
  | JobResult
  | { type: 'failed'; message: string }
  | { type: 'error'; message: string; generation: number; stage: Stage; ended: boolean }
  | { type: 'closed'; watchdogs: number };

export type ToWorker = Job | { type: 'close' };

/** The worker's side: ranges for one result, each file's text read once (the checker's, else the disk's). */
export function wireOf(textOf: (file: string) => string | undefined) {
  const indexes = new Map<string, LineIndex>();
  const index = (file: string) => {
    let found = indexes.get(file);
    if (!found) {
      let text = textOf(file);
      if (text === undefined) {
        try {
          text = readFileSync(file, 'utf8');
        } catch {
          text = '';
        }
      }
      indexes.set(file, (found = new LineIndex(text)));
    }
    return found;
  };
  return (diagnostic: Diagnostic, kind: Kind): WireDiagnostic => ({
    kind,
    diagnostic,
    range: index(diagnostic.file).range(diagnostic.start, diagnostic.end),
    related: (diagnostic.related ?? []).map((related) => ({ file: related.file, message: related.message, range: index(related.file).range(related.start, related.end) })),
    edits: (diagnostic.fix?.edits ?? []).map((edit) => ({ file: edit.file, text: edit.text, range: index(edit.file).range(edit.start, edit.end) })),
  });
}
