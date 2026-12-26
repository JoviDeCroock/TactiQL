/**
 * The second oracle's run of one program and its judgement (oracleRecorder.ts), shared by the matrix
 * (oracleMatrix.test.ts) and the generated programs (oracleGenerated.test.ts).
 */
import { readFileSync } from 'node:fs';
import type { GraphQLSchema } from 'graphql';
import type { Diagnostic } from '../src/index.ts';
import {
  createElement,
  documentsOf,
  judge,
  pathKey,
  ProgramLoader,
  Recorder,
  render,
  saidOf,
  selects,
  type Marked,
  type Verdict,
} from './oracleRecorder.ts';

/** The families whose `Cell` is a component, rendered with `{ flag }`. */
const RENDERED = new Set(['renders', 'copies', 'generated']);

/**
 * The cell's own source, run once for each `flag` and each member of an abstract type, on data that records every read.
 * The run's reads, and whether it threw.
 */
export async function run(
  name: string,
  file: string,
  schema: GraphQLSchema,
  marked: readonly (Marked & { file: string })[],
) {
  const runs: { reads: Recorder['reads']; elements: Recorder['elements']; threw?: unknown }[] = [];
  const family = name.split('_')[0]!;
  for (const flag of [true, false]) {
    for (const variant of [0, 1]) {
      const recorder = new Recorder(schema, variant);
      const loader = new ProgramLoader(
        () => recorder.api(),
        () => recorder.elements,
        (at) => marked.filter((mark) => mark.file === at),
      );
      let threw: unknown;
      try {
        const { Cell } = loader.load(file) as { Cell: (...args: unknown[]) => unknown };
        if (RENDERED.has(family)) await render(createElement(Cell as never, { flag } as never));
        else if (name === 'again_union')
          await render(
            createElement(Cell as never, { item: recorder.object(variant ? 'User' : 'Todo', 'prop:item') } as never),
          );
        else if (family === 'again') {
          const todo = recorder.object('Todo', 'prop:todo');
          const props = {
            todo,
            todos: [todo, recorder.object('Todo', 'prop:todos')],
            other: recorder.object('Todo', 'prop:other'),
            holder: { todo },
            flag,
          };
          await render(createElement(Cell as never, props as never));
        } else if (family === 'through') await Cell();
        else if (family === 'promise') await Cell(flag, 'text');
        else await Cell(flag);
      } catch (error) {
        threw = error;
      }
      runs.push({ reads: recorder.reads, elements: recorder.elements, threw });
    }
  }
  return runs;
}

export interface Judged {
  /** A read neither selected nor refused, or a program the compiler accepted that threw. */
  failures: string[];
  verdicts: Set<Verdict>;
  /** Some run threw. */
  threw: boolean;
}

/**
 * Each field the run reads is selected, or a TACTIQL1xxx sits on the read or on the value's way to it; a read with
 * neither fails, also in a program refused for something else. On data with every field, a program the compiler accepts
 * runs to its end.
 */
export async function judgeRuns(
  name: string,
  file: string,
  schema: GraphQLSchema,
  errors: readonly Diagnostic[],
  operations: readonly { document: string }[],
): Promise<Judged> {
  const refusals = errors.filter((error) => /^TACTIQL1/.test(error.code));
  const said = refusals.flatMap((error) => saidOf(error, (at) => readFileSync(at, 'utf8')));
  const marked = refusals.flatMap((error) => [error, ...(error.related ?? [])]);
  const documents = documentsOf(operations.map((operation) => operation.document));
  const failures: string[] = [];
  const verdicts = new Set<Verdict>();
  let threw = false;
  for (const { reads, elements, threw: error } of await run(name, file, schema, marked)) {
    if (error !== undefined) {
      threw = true;
      if (!errors.length) failures.push(`${name}: accepted, and threw when run: ${(error as Error).message}`);
    }
    for (const read of reads) {
      const verdict = judge(read, selects(schema, documents, read), said, elements);
      verdicts.add(verdict);
      if (verdict === 'unselected') {
        const at = read.stack[0];
        failures.push(
          `${name}: reads ${pathKey(read)}${at ? ` at ${at.line}:${at.column}` : ''}, which is not selected, and no TACTIQL1xxx is on the read or on its way`,
        );
      }
    }
  }
  return { failures, verdicts, threw };
}
