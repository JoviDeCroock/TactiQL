/**
 * Reads the compiler follows step by step, however many steps: a list handed from function to function before something
 * is put into it, and a key a function hands on to itself. Stopping after some steps would leave a field out.
 */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `type Query { todos(limit: Int!): [Todo!]! todo(id: ID!): Todo }
type Todo { id: ID! text: String! author: User } type User { id: ID! name: String! }`;

/** `put0(into, todo)` hands both to `put1`, and so on; the last one puts the item in. */
const chain = Array.from(
  { length: 9 },
  (_, at) =>
    `export function put${at}(into: Todo[], todo: Todo): void { ${at === 8 ? 'into.push(todo)' : `put${at + 1}(into, todo)`}; }`,
);
const HELPERS = `import type { Todo } from './graphql';
${chain.join('\n')}
export function turns(into: Todo[], a: Todo, b: Todo, n: number): void { into.push(a); if (n) turns(into, b, a, n - 1); }
export function ping(into: Todo[], a: Todo, b: Todo, n: number): void { into.push(a); if (n) pong(into, b, a, n - 1); }
function pong(into: Todo[], a: Todo, b: Todo, n: number): void { ping(into, a, b, n); }
export function around(into: Todo[], n: number): void { if (n) back(into, n - 1); }
function back(into: Todo[], n: number): void { around(into, n); }
`;
const SIX = `function pick<T, K extends keyof T>(xs: readonly T[], a: K, b: K, c: K, d: K, e: K, f: K, depth: number): T[K][] {
  return depth === 0 ? xs.map((x) => x[a]) : pick(xs, b, c, d, e, f, a, depth - 1);
}`;
const TRACK = `type Shape = { text: string; author: User | null };
declare function track(shape: Shape): void;
function shown<T extends { text: string }>(x: T) { return x.text; }`;

/** What is done with `first`, whether its `text` is selected, and what is said. */
const CASES: Readonly<Record<string, readonly [body: string, text: boolean, codes: string[], before?: string]>> = {
  nineSteps: ['const rows = list.slice(); put0(rows, first); return rows.map((row) => row.text);', true, []],
  fourSteps: ['const rows = list.slice(); put5(rows, first); return rows.map((row) => row.text);', true, []],
  turnsAround: [
    'const rows: Todo[] = []; turns(rows, list[0]!, first, 1); return rows.map((row) => row.text);',
    true,
    [],
  ],
  eachOther: ['const rows: Todo[] = []; ping(rows, list[0]!, first, 1); return rows.map((row) => row.text);', true, []],
  putsNothing: [
    'const rows = [...list]; around(rows, 2); void first.id; return rows.map((row) => row.text);',
    false,
    [],
  ],
  sixKeys: [`return pick([first], 'id', 'id', 'id', 'id', 'id', 'text', 5);`, true, [], SIX],
  // A call that sees what it is given asks for the same type before one that is out of sight: the second is still said.
  seenBefore: ['const text = shown<Shape>(first); track(first); return text;', true, ['TACTIQL1007'], TRACK],
};

describe.each<BackendName>(['typescript', 'tsrs'])('reads many steps away (%s)', (backend) => {
  it(
    'are selected, or said',
    async () => {
      const { diagnostics, operations } = await checkProject(
        SDL,
        {
          'helpers.ts': HELPERS,
          ...Object.fromEntries(
            Object.entries(CASES).map(([name, [body, , , before = '']]) => [
              `${name}.ts`,
              `import { startQuery, type Todo, type User } from './graphql';
import { around, ping, put0, put5, turns } from './helpers';
${before}
export function use_${name}() {
  const query = startQuery();
  const list = query.todos({ limit: 1 });
  const first = query.todo({ id: '1' })!;
  ${body}
}
`,
            ]),
          ),
        },
        backend,
      );
      const found = Object.keys(CASES).map((name) => {
        const document = operations.find((each) => each.name.startsWith(`${name}_`))?.document ?? '';
        const text = /\btodo\([^)]*\) \{(?:[^{}]|\{[^}]*\})*\btext\b/.test(document.replace(/\s+/g, ' '));
        return [name, text, diagnostics.filter((each) => each.file.endsWith(`/${name}.ts`)).map((each) => each.code)];
      });
      expect(found).toEqual(Object.entries(CASES).map(([name, [, text, codes]]) => [name, text, codes]));
    },
    compileLimit(4),
  );
});
