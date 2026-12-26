/**
 * Cells of the returned-list table (see soundness.test.ts): what an array method that
 * takes a function makes of a list of schema data, kept in a const, a let, returned
 * directly, in an object, or through `useMemo`, by a hook that starts the query and by a
 * helper given the list. Each cell's caller reads a field of what comes back, and must
 * compile to a document that selects it.
 */

interface Method {
  name: string;
  /** What it makes of `all` (a `readonly Todo[]`). */
  expr: string;
  /** What the caller reads of it, as an expression over `v`. */
  read: string;
  /** What that read gives for the server's three todos. */
  expected: unknown;
}

const TEXTS = ['todo 1', 'todo 2', 'todo 3'];

export const METHODS: readonly Method[] = [
  {
    name: 'filter',
    expr: 'all.filter((todo) => !todo.done)',
    read: 'v.map((todo) => todo.text)',
    expected: ['todo 1', 'todo 3'],
  },
  {
    name: 'filterGuard',
    expr: 'all.filter((todo): todo is Todo => !todo.done)',
    read: 'v.map((todo) => todo.text)',
    expected: ['todo 1', 'todo 3'],
  },
  { name: 'find', expr: 'all.find((todo) => todo.done)', read: 'v?.text', expected: 'todo 2' },
  { name: 'findLast', expr: 'all.findLast((todo) => !todo.done)', read: 'v?.text', expected: 'todo 3' },
  { name: 'mapSame', expr: 'all.map((todo) => todo)', read: 'v.map((todo) => todo.text)', expected: TEXTS },
  {
    name: 'mapField',
    expr: 'all.map((todo) => todo.author)',
    read: 'v.map((user) => user.name)',
    expected: ['user 1', 'user 2', 'user 3'],
  },
  {
    name: 'flatMap',
    expr: 'all.flatMap((todo) => (todo.done ? [] : [todo]))',
    read: 'v.map((todo) => todo.text)',
    expected: ['todo 1', 'todo 3'],
  },
  {
    name: 'sort',
    expr: '[...all].sort((a, b) => b.id.localeCompare(a.id))',
    read: 'v.map((todo) => todo.text)',
    expected: [...TEXTS].reverse(),
  },
  {
    name: 'toSorted',
    expr: 'all.toSorted((a, b) => b.id.localeCompare(a.id))',
    read: 'v.map((todo) => todo.text)',
    expected: [...TEXTS].reverse(),
  },
  {
    name: 'arrayFrom',
    expr: 'Array.from(all, (todo) => todo.author)',
    read: 'v.map((user) => user.name)',
    expected: ['user 1', 'user 2', 'user 3'],
  },
  {
    name: 'groupBy',
    expr: "Object.groupBy(all, (todo) => (todo.done ? 'done' : 'open'))",
    read: 'v.open?.map((todo) => todo.text)',
    expected: ['todo 1', 'todo 3'],
  },
  {
    name: 'reduce',
    expr: 'all.reduce<Todo[]>((kept, todo) => (todo.done ? kept : [...kept, todo]), [])',
    read: 'v.map((todo) => todo.text)',
    expected: ['todo 1', 'todo 3'],
  },
];

interface Form {
  name: string;
  /** The function's body after `all` is known. */
  body: (expr: string) => string;
  /** How the caller gets `v` from what the function returns. */
  take: (result: string) => string;
}

export const FORMS: readonly Form[] = [
  { name: 'const', body: (expr) => `const kept = ${expr};\n  return kept;`, take: (result) => result },
  { name: 'let', body: (expr) => `let kept = ${expr};\n  return kept;`, take: (result) => result },
  { name: 'direct', body: (expr) => `return ${expr};`, take: (result) => result },
  {
    name: 'object',
    body: (expr) => `const kept = ${expr};\n  return { kept, other: 1 };`,
    take: (result) => `${result}.kept`,
  },
  {
    name: 'memo',
    body: (expr) => `const kept = useMemo(() => ${expr}, [all]);\n  return kept;`,
    take: (result) => result,
  },
];

export interface Cell {
  id: string;
  code: string;
  expected: unknown;
}

export function* returnedCells(): Generator<Cell> {
  for (const method of METHODS) {
    for (const form of FORMS) {
      for (const where of ['hook', 'helper'] as const) {
        const fn =
          where === 'hook'
            ? `function useKept() {\n  const all = startQuery().todos({ limit: 3 });\n  ${form.body(method.expr)}\n}`
            : `function kept(all: readonly Todo[]) {\n  ${form.body(method.expr)}\n}`;
        const result = where === 'hook' ? 'useKept()' : 'kept(startQuery().todos({ limit: 3 }))';
        const code =
          "import { startQuery, type Todo } from '../graphql';\nimport { useMemo } from './hooks';\n\n" +
          `${fn}\n\nexport function Run() {\n  const v = ${form.take(result)};\n  return ${method.read};\n}\n`;
        yield { id: `${method.name}/${form.name}/${where}`, code, expected: method.expected };
      }
    }
  }
}
