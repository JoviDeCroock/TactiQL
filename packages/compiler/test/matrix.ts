/**
 * Cells of the passed-value matrix (see soundness.test.ts): each kind of value a call can
 * pass for a child's prop (`PassedValue`: a literal, a hoisted expression, a slot of the
 * caller, a computation over its slots, a value every query can compute, an object
 * literal, and values no query can compute), against each kind of argument the child
 * makes of it (a field argument as passed, computed over it, computed over it and
 * another prop, a condition, a feed's page argument, an argument object, a hook's
 * parameter), with the caller where the query starts or receiving data itself.
 */

/** The run's arguments: `size`, `flag` and `opts` of the function that starts the query. */
export const ARGS = [5, true, { size: 5 }] as const;

type Kind = 'number' | 'boolean' | 'object';

interface Child {
  name: string;
  kind: Kind;
  /** The child's code; it is called as `call(user, value)`. */
  code: string;
  call: string;
  /** What it returns for the value passed, as the source computes it. */
  expected: (value: unknown) => unknown;
}

const avatar = (size: unknown) => `avatar-${size}`;

export const CHILDREN: readonly Child[] = [
  {
    name: 'plain',
    kind: 'number',
    call: 'child',
    code: 'function child(user: User, v: number) { return user.avatar({ size: v }); }',
    expected: avatar,
  },
  {
    name: 'computedOne',
    kind: 'number',
    call: 'child',
    code: 'function child(user: User, v: number) { return user.avatar({ size: v * 2 }); }',
    expected: (v) => avatar((v as number) * 2),
  },
  {
    name: 'computedMany',
    kind: 'number',
    call: 'child',
    code: 'function child(user: User, v: number, w = 3) { return user.avatar({ size: v + w }); }',
    expected: (v) => avatar((v as number) + 3),
  },
  {
    name: 'condition',
    kind: 'boolean',
    call: 'child',
    code: 'function child(user: User, v: boolean) { return v ? user.name : null; }',
    expected: (v) => (v ? 'user 1' : null),
  },
  {
    name: 'page',
    kind: 'number',
    call: 'child',
    code:
      'function child(user: User, v: number) {\n' +
      '  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: v, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));\n' +
      "  return feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.text)).join(',');\n}",
    expected: () => 'todo 11,todo 12,todo 13',
  },
  {
    name: 'object',
    kind: 'object',
    call: 'child',
    code: 'function child(user: User, v: { size: number }) { return user.avatar(v); }',
    expected: (v) => avatar((v as { size: number }).size),
  },
  {
    name: 'hook',
    kind: 'number',
    call: 'useChild',
    code: 'function useChild(user: User, v: number) { return user.avatar({ size: v }); }',
    expected: avatar,
  },
];

interface Passed {
  name: string;
  kind: Kind;
  root: 'operation' | 'fragment' | 'both';
  expr: string;
  /** Statements before the call, in the function that makes it. */
  setup?: string;
  /** The value it has in the run; undefined where no query can compute it (the cell must be an error). */
  value?: unknown;
}

export const PASSED: readonly Passed[] = [
  // Numbers.
  { name: 'literal', kind: 'number', root: 'both', expr: '8', value: 8 },
  { name: 'hoist', kind: 'number', root: 'operation', expr: 'size', value: 5 },
  { name: 'hoistComputed', kind: 'number', root: 'operation', expr: 'size + 1', value: 6 },
  { name: 'slot', kind: 'number', root: 'fragment', expr: 'n', value: 5 },
  { name: 'computed', kind: 'number', root: 'fragment', expr: 'n + 1', value: 6 },
  { name: 'ambient', kind: 'number', root: 'both', expr: 'SIZES.avatar', value: 8 },
  { name: 'signal', kind: 'number', root: 'both', expr: 'level.value', value: 8 },
  // A conversion of the language's is computed as the operators are; a call of the program's is not.
  { name: 'conversion', kind: 'number', root: 'fragment', expr: 'Math.round(n)', value: 5 },
  { name: 'hoistConversion', kind: 'number', root: 'operation', expr: 'Math.round(size)', value: 5 },
  { name: 'call', kind: 'number', root: 'fragment', expr: '(() => n)()' },
  { name: 'written', kind: 'number', root: 'both', setup: 'let k = 8;\n  k = 9;', expr: 'k' },
  { name: 'late', kind: 'number', root: 'operation', expr: 'todo.text.length' },
  // Booleans.
  { name: 'literal', kind: 'boolean', root: 'both', expr: 'false', value: false },
  { name: 'hoist', kind: 'boolean', root: 'operation', expr: 'flag', value: true },
  { name: 'hoistComputed', kind: 'boolean', root: 'operation', expr: '!flag', value: false },
  { name: 'slot', kind: 'boolean', root: 'fragment', expr: 'on', value: true },
  { name: 'computed', kind: 'boolean', root: 'fragment', expr: '!on', value: false },
  { name: 'ambient', kind: 'boolean', root: 'both', expr: 'SIZES.on', value: true },
  { name: 'signal', kind: 'boolean', root: 'both', expr: 'shown.value', value: true },
  // A condition no query can compute widens: the field is fetched regardless.
  { name: 'call', kind: 'boolean', root: 'fragment', expr: 'Boolean(on)', value: true },
  // Argument objects.
  { name: 'literal', kind: 'object', root: 'both', expr: '{ size: 8 }', value: { size: 8 } },
  { name: 'hoist', kind: 'object', root: 'operation', expr: 'opts', value: { size: 5 } },
  { name: 'hoistMember', kind: 'object', root: 'operation', expr: '{ size: size }', value: { size: 5 } },
  { name: 'slot', kind: 'object', root: 'fragment', expr: 'opts', value: { size: 5 } },
  { name: 'slotMember', kind: 'object', root: 'fragment', expr: '{ size: n }', value: { size: 5 } },
  { name: 'computedMember', kind: 'object', root: 'fragment', expr: '{ size: n + 1 }', value: { size: 6 } },
  { name: 'ambient', kind: 'object', root: 'both', expr: 'SIZES.object', value: { size: 8 } },
  { name: 'ambientMember', kind: 'object', root: 'both', expr: '{ size: SIZES.avatar }', value: { size: 8 } },
  { name: 'conversionMember', kind: 'object', root: 'fragment', expr: '{ size: Math.round(n) }', value: { size: 5 } },
  { name: 'call', kind: 'object', root: 'fragment', expr: '{ size: (() => n)() }' },
];

export interface Cell {
  id: string;
  code: string;
  /** What `Run(...ARGS)` returns, or undefined where the cell must be an error. */
  expected: unknown;
  error: boolean;
  /** Compiled and checked, not run: a definition's query starts outside the runner's stand-ins. */
  compileOnly?: boolean;
}

const HEADER =
  "import { signal } from '@preact/signals';\nimport { defineQuery, startPages, startQuery, type Todo, type User } from '../graphql';\n\n" +
  'const SIZES = { avatar: 8, on: true, object: { size: 8 } };\nconst level = signal(8);\nconst shown = signal(true);\n\n';

type Root = 'operation' | 'fragment' | 'definition';

/** The function that starts the query, with the call where the data is: in it, in a function it passes the data to, or reading a definition's data. */
function rooted(root: Root, call: string, setup: string): string {
  const run = 'export function Run(size: number, flag: boolean, opts: { size: number }) {\n';
  switch (root) {
    case 'operation':
      return `${run}  const todo = startQuery().todo({ id: '1' });\n${setup}  return todo && todo.author && ${call};\n}\n`;
    case 'fragment':
      return (
        `function middle(todo: Todo, n: number, on: boolean, opts: { size: number }) {\n${setup}  return todo.author && ${call};\n}\n` +
        `${run}  const todo = startQuery().todo({ id: '1' });\n  return todo && middle(todo, size, flag, opts);\n}\n`
      );
    case 'definition':
      return (
        'const one = defineQuery((query, { id }: { id: string }) => query.todo({ id }));\n' +
        `${run}  const todo = startQuery(one, { id: '1' });\n${setup}  return todo && todo.author && ${call};\n}\n`
      );
  }
}

export function cells(): Cell[] {
  const out: Cell[] = [];
  for (const child of CHILDREN) {
    for (const passed of PASSED.filter((each) => each.kind === child.kind)) {
      for (const root of ['operation', 'fragment', 'definition'] as const) {
        // A definition's reader passes what the operation root's code may: its query starts with the definition's argument alone.
        const where = root === 'definition' ? 'operation' : root;
        if (passed.root !== 'both' && passed.root !== where) continue;
        const call = `${child.call}(todo.author, ${passed.expr})`;
        const setup = passed.setup ? `  ${passed.setup}\n` : '';
        // What the component that starts a definition's query has (its props) is not in the definition's argument;
        // a condition on it widens, as one no query can compute does.
        const value =
          root === 'definition' && passed.name.startsWith('hoist') && passed.kind !== 'boolean'
            ? undefined
            : passed.value;
        out.push({
          id: `${child.name} × ${passed.kind} ${passed.name} × ${root}`,
          code: `${HEADER}${child.code}\n\n${rooted(root, call, setup)}`,
          expected: value === undefined ? undefined : child.expected(value),
          error: value === undefined,
          ...(root === 'definition' ? { compileOnly: true } : {}),
        });
      }
    }
  }
  // Props passed as an object, where a spread or a computed key after a prop may override it.
  const props = 'function child({ user, v }: { user: User; v: number }) { return user.avatar({ size: v }); }';
  const key = "const key: string = 'v';\n  ";
  for (const [name, call, setup] of [
    ['props × object as passed', 'child({ user: todo.author, v: n })', ''],
    ['props × spread after it', 'child({ user: todo.author, v: n, ...(on ? {} : { v: 9 }) })', ''],
    ['props × computed key after it', 'child({ user: todo.author, v: n, [key]: 9 })', key],
  ] as const) {
    out.push({
      id: `${name} × fragment`,
      code: `${HEADER}${props}\n\n${rooted('fragment', call, setup)}`,
      expected: name.endsWith('as passed') ? avatar(5) : undefined,
      error: !name.endsWith('as passed'),
    });
  }
  // Nothing passed, and a default no query can compute; and a literal one.
  for (const root of ['operation', 'fragment'] as const) {
    out.push({
      id: `dynamic default × nothing passed × ${root}`,
      code: `${HEADER}function child(user: User, v: number = Date.now() > 0 ? 8 : 9) { return user.avatar({ size: v }); }\n\n${rooted(root, 'child(todo.author)', '')}`,
      expected: undefined,
      error: true,
    });
    out.push({
      id: `literal default × nothing passed × ${root}`,
      code: `${HEADER}function child(user: User, v = 8) { return user.avatar({ size: v }); }\n\n${rooted(root, 'child(todo.author)', '')}`,
      expected: avatar(8),
      error: false,
    });
  }
  return out;
}
