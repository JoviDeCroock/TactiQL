/**
 * Members written from themselves or from one another (`window.track = window.track || f`): what one may hold is asked
 * for while it is being found. It was asked for without end, and the check failed with "Maximum call stack size exceeded".
 */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { CyclicCache } from '../src/checker/text-reads.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todo: Todo! }
type Todo { id: ID! text: String! note: String done: Boolean }
`;

describe.each<BackendName>(['typescript', 'tsrs'])('members written from themselves, on %s', (backend) => {
  it(
    'follows what each may hold',
    async () => {
      const result = await checkProject(
        SDL,
        {
          'track.ts': `import type { Todo } from './graphql';
declare global { interface Window { track: (todo: Todo) => void; first: (todo: Todo) => string; second: (todo: Todo) => string } }
window.track = window.track || (() => {});
window.first = window.second || ((todo) => todo.text);
window.second = window.first || ((todo) => String(todo.note));
export {};`,
          'App.tsx': `import './track';
import { startQuery } from './graphql';
export function Track() { const { todo } = startQuery(); window.track(todo); return <p>{todo.id}</p>; }
export function First() { return <p>{window.first(startQuery().todo)}</p>; }
export function Second() { return <p>{window.second(startQuery().todo)}</p>; }`,
        },
        backend,
      );
      expect(result.diagnostics.map((each) => `${each.line}: ${each.code}: ${each.message}`)).toEqual([]);
      const fields = (name: string) =>
        result.operations
          .find((each) => each.name === `App_${name}Query`)!
          .document.match(/\b(id|text|note|done)\b/g)!
          .sort();
      expect(fields('Track')).toEqual(['id']);
      expect(fields('First')).toEqual(['id', 'note', 'text']);
      expect(fields('Second')).toEqual(['id', 'note', 'text']);
    },
    compileLimit(4),
  );
});

/** Collects the names each entry of a graph reaches, as a computation that asks for the next ones does. */
function reaching(graph: Record<string, readonly string[]>) {
  const cache = new CyclicCache<string, readonly string[]>(() => []);
  let runs = 0;
  const from = (name: string): readonly string[] =>
    cache.get(name, () => {
      runs++;
      return [...new Set([name, ...graph[name]!.flatMap(from)])].sort();
    }).value;
  return { from, runs: () => runs };
}

describe('CyclicCache', () => {
  it('has the whole answer for each entry, whichever is asked for first', () => {
    const graph = { a: ['b', 'c'], b: ['a', 'd'], c: ['b', 'c'], d: [], e: ['d', 'a'] };
    for (const first of Object.keys(graph)) {
      const { from } = reaching(graph);
      from(first);
      for (const name of ['a', 'b', 'c']) expect(from(name)).toEqual(['a', 'b', 'c', 'd']);
      expect(from('d')).toEqual(['d']);
      expect(from('e')).toEqual(['a', 'b', 'c', 'd', 'e']);
    }
  });

  it('computes each entry once per entry asked for from outside', () => {
    const names = Array.from({ length: 12 }, (_, index) => `n${index}`);
    const { from, runs } = reaching(Object.fromEntries(names.map((name) => [name, names])));
    expect(from('n0')).toEqual([...names].sort());
    expect(runs()).toBe(12);
  });

  it('keeps nothing of a computation that failed', () => {
    const cache = new CyclicCache<string, number>(() => 0);
    const failing = () =>
      cache.get('a', () => cache.get('b', () => cache.get('a', () => 1).value + 1).value + Number(fail()));
    const fail = () => {
      throw new Error('failed');
    };
    expect(failing).toThrow('failed');
    expect(cache.get('b', () => 5)).toEqual({ value: 5, partial: false });
    expect(cache.get('a', () => 6)).toEqual({ value: 6, partial: false });
  });
});
