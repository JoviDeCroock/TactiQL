/**
 * Every note TACTIQL1342 the guard fixtures produce says something true, checked by doing what it says:
 *
 * - "what X reads is fetched whatever the guard says": X costs something, so the document without X
 *   (the place replaced by `null`) is smaller. A note on a place another way fetches anyway (QA #9)
 *   fails here: removing the place changes nothing.
 * - compute-before, "declared at line n, after startQuery()": the declaration moved above the
 *   statement that starts the query compiles (it uses nothing declared after that statement), and
 *   the guard is then kept: no note. A note telling to move a value computed from the query (QA #17)
 *   fails here: the value cannot move.
 * - compute-before with a call: `const ok = <call>;` above the start and `ok` in its place: no note.
 *
 * One recompile per note, on a module overlay: cheap enough for every fixture's notes.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  droppedIn,
  resolveConfig,
  type BackendName,
  type LinkedOperation,
  type WhyDroppedGuard,
} from '../src/index.ts';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

/** The offset of a 1-based line and column. */
const offsetOf = (text: string, line: number, column: number) =>
  text
    .split('\n')
    .slice(0, line - 1)
    .reduce((sum, each) => sum + each.length + 1, 0) +
  column -
  1;

describe.each<[string, BackendName]>([
  ['guards', 'typescript'],
  ['guards', 'tsrs'],
  ['guards-qa', 'typescript'],
  ['guards-qa', 'tsrs'],
])('the notes of fixtures/%s hold, on %s', (fixture, backend) => {
  const root = join(fixtures, fixture);
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  }, compileLimit(3));
  afterAll(() => compiler.close());

  /** Every guard a note is made of, with its operation. */
  const noted = () => {
    const out: { operation: LinkedOperation; guard: WhyDroppedGuard; fields: string[] }[] = [];
    for (const operation of compiler.check().operations) {
      if (operation.kind !== 'query') continue;
      const ir = compiler.analyze(operation.file)?.operations.find((each) => each.name === operation.name);
      if (!ir) continue;
      for (const { guard, fields } of droppedIn(compiler, ir, operation)) out.push({ operation, guard, fields });
    }
    return out;
  };
  /** The operation's document after `edit` of a module (then put back), with the notes it then has. */
  const after = (operation: LinkedOperation, file: string, edit: (text: string) => string) => {
    const text = readFileSync(file, 'utf8');
    try {
      compiler.transform(file, edit(text));
      const again = compiler.transform(operation.file)!.operations.find((each) => each.name === operation.name);
      const ir = compiler.analyze(operation.file)?.operations.find((each) => each.name === operation.name);
      return {
        document: again?.document,
        dropped: again && ir ? droppedIn(compiler, ir, again).map((entry) => entry.guard.text) : [],
      };
    } finally {
      compiler.transform(file, text);
    }
  };

  it('each note is of a place that costs something: without the places noted the document is smaller', () => {
    const notes = noted();
    expect(notes.length).toBeGreaterThan(5);
    // Places of one part each noted (`{a && <Details />}{b && <Details />}`) cost together: removed together.
    const groups = new Map<string, typeof notes>();
    for (const note of notes) {
      const key = `${note.operation.name}\0${note.guard.around.file}\0${note.guard.around.spread ?? note.guard.around.text}`;
      groups.set(key, [...(groups.get(key) ?? []), note]);
    }
    const wrong: string[] = [];
    for (const group of groups.values()) {
      const { operation } = group[0]!;
      const places = [
        ...new Map(group.map(({ guard }) => [`${guard.around.line}:${guard.around.column}`, guard.around])).values(),
      ];
      if (places.some((around) => around.text.includes('…'))) continue; // (a place written over lines: its text is cut)
      const document = after(operation, places[0]!.file, (text) => {
        const at = places
          .map((around) => ({ around, offset: offsetOf(text, around.line, around.column) }))
          .sort((a, b) => b.offset - a.offset);
        for (const { around, offset } of at) {
          expect(text.slice(offset, offset + around.text.length)).toBe(around.text);
          text = text.slice(0, offset) + 'null' + text.slice(offset + around.text.length);
        }
        return text;
      }).document;
      if (document === operation.document) {
        wrong.push(
          ...group.map(
            ({ guard }) =>
              `${operation.name}: "${guard.text}" around ${guard.around.text} (${guard.around.file.slice(root.length + 1)}:${guard.around.line})`,
          ),
        );
      }
    }
    expect(wrong).toEqual([]);
  });

  it('each compute-before note is a move that compiles and keeps the guard', () => {
    let checked = 0;
    const wrong: string[] = [];
    for (const { operation, guard } of noted()) {
      const late = /^declared at line (\d+), after startQuery\(\)$/.exec(guard.why);
      const call = guard.why === 'a call' && !guard.passed;
      if (!late && !call) continue;
      const lines = readFileSync(guard.file, 'utf8').split('\n');
      // The statement that starts the query: the closest line above the guard's declaration (or the guard) that calls startQuery().
      const from = late ? Number(late[1]) - 1 : guard.line - 1;
      let start = from;
      while (start >= 0 && !lines[start]!.includes('startQuery(')) start--;
      if (start < 0) continue;
      checked++;
      const indent = /^\s*/.exec(lines[start]!)![0];
      const result = after(operation, guard.file, () => {
        const edited = [...lines];
        if (late) {
          // It may use nothing declared between the start and itself.
          const moved = edited[from]!;
          const declared = edited.slice(start, from).flatMap((line) =>
            [...line.matchAll(/\b(?:const|let|var)\s+(?:\[([^\]]*)\]|\{([^}]*)\}|([\w$]+))/g)].flatMap((match) =>
              (match[1] ?? match[2] ?? match[3] ?? '')
                .split(',')
                .map((name) => name.trim().split(/[:=\s]/)[0]!)
                .filter(Boolean),
            ),
          );
          const initializer = moved.slice(moved.indexOf('=') + 1);
          const used = declared.filter((name) =>
            new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\b`).test(initializer),
          );
          if (used.length)
            wrong.push(
              `${operation.name}: "${guard.text}" cannot move above line ${start + 1}: it uses ${used.join(', ')}`,
            );
          edited.splice(from, 1);
          edited.splice(start, 0, moved);
        } else {
          const line = guard.line - 1;
          edited[line] =
            edited[line]!.slice(0, guard.column - 1) + 'ok' + edited[line]!.slice(guard.column - 1 + guard.text.length);
          edited.splice(start, 0, `${indent}const ok = ${guard.text};`);
        }
        return edited.join('\n');
      });
      if (result.dropped.includes(late ? guard.text : 'ok'))
        wrong.push(`${operation.name}: "${guard.text}" moved above the start is still dropped`);
    }
    if (fixture === 'guards') expect(checked).toBeGreaterThan(1);
    expect(wrong).toEqual([]);
  });
});
