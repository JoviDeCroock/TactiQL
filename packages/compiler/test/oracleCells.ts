/**
 * The oracle matrix (see oracleMatrix.test.ts): every container of functions the compiler follows (an object literal, a
 * list, a Map, a Set, a generator, an iterable class, a class's methods, a factory, a conditional, a parameter's default,
 * a prototype write, ...) × every way a function leaves it (a call, an alias, a pattern, iteration, a spread, `Array.from`,
 * an iterator's `.next().value`, `forEach`, a helper, a return, ...). Each cell is a module whose `Cell` hands one todo to
 * two candidates that read different fields (`reads`), or that return different parts of it which `Cell` then reads
 * (`returns`): its document must have both, or the compiler must refuse it. No third outcome. Containers include a
 * function typed any the candidates pass through; `throughCells` sends the data itself through one.
 */

export interface Container {
  name: string;
  /** Module-level declarations; `A` and `B` are the two candidates. */
  defs: string;
  /** One candidate, chosen at run time by `flag`. */
  one: string;
  /** Every candidate, as an iterable (undefined: the container has no such form). */
  all?: string;
  /** The container itself, when it has its own forEach (a list, a Map, a Set). */
  own?: string;
  /** What gives [key, candidate] pairs, when there is one. */
  entries?: string;
}

export interface Kind {
  name: string;
  /** What each candidate gives of `todo`. */
  a: string;
  b: string;
  /** The candidates' type. */
  fn: string;
  /** What `Cell` does with what a candidate gives. */
  use: (value: string) => string;
  /** What the document must have: each candidate's reads. */
  expect: RegExp[];
}

export const kinds: Kind[] = [
  {
    name: 'reads',
    a: 'todo.text',
    b: 'String(todo.done)',
    fn: '(todo: Todo) => string',
    use: (v) => v,
    expect: [/\btext\b/, /\bdone\b/],
  },
  {
    name: 'returns',
    a: 'todo.author',
    b: 'todo.comments({ first: 1 })[0]?.author',
    fn: '(todo: Todo) => User | null | undefined',
    use: (v) => `${v}?.name`,
    // A's author under the todo, B's under its comment: both with their name.
    expect: [/\bcomments\b[^}]*\bauthor\b[^}]*\bname\b/, /\bauthor\b[^]*\bauthor\b/],
  },
];

/** `refs`: the candidates by name (components, `componentCells`), with their type; otherwise function literals of `kind`. */
export function containersFor(kind: Kind, refs?: { A: string; B: string; fn: string }): Container[] {
  const A = refs?.A ?? `(todo: Todo) => ${kind.a}`;
  const B = refs?.B ?? `(todo: Todo) => ${kind.b}`;
  const fn = refs?.fn ?? kind.fn;
  return [
    {
      name: 'object',
      defs: `const box = { a: ${A}, b: ${B} };`,
      one: `box[flag ? 'a' : 'b']`,
      all: 'Object.values(box)',
      entries: 'Object.entries(box)',
    },
    {
      name: 'array',
      defs: `const list = [${A}, ${B}];`,
      one: 'list[flag ? 0 : 1]!',
      all: 'list',
      own: 'list',
      entries: 'list.entries()',
    },
    {
      name: 'map',
      defs: `const map = new Map([['a', ${A}], ['b', ${B}]]);`,
      one: "map.get(flag ? 'a' : 'b')!",
      all: 'map.values()',
      own: 'map',
      entries: 'map.entries()',
    },
    {
      name: 'set',
      defs: `const set = new Set([${A}, ${B}]);`,
      one: '[...set][flag ? 0 : 1]!',
      all: 'set',
      own: 'set',
      entries: 'set.entries()',
    },
    {
      name: 'generator',
      defs: `function* both() { yield ${A}; yield ${B}; }`,
      one: '[...both()][flag ? 0 : 1]!',
      all: 'both()',
    },
    {
      name: 'iterable',
      defs: `class Pair { *[Symbol.iterator]() { yield ${A}; yield ${B}; } }`,
      one: '[...new Pair()][flag ? 0 : 1]!',
      all: 'new Pair()',
    },
    {
      name: 'destructuredParam',
      defs: `function choose({ a, b }: { a: ${fn}; b: ${fn} }, flag: boolean) { return flag ? a : b; }`,
      one: `choose({ a: ${A}, b: ${B} }, flag)`,
    },
    {
      name: 'eitherObject',
      defs: `const oa = { read: ${A} };\nconst ob = { read: ${B} };`,
      one: '(flag ? oa : ob).read',
    },
    {
      name: 'returns',
      defs: `function pick(flag: boolean) {\n  if (flag) return ${A};\n  return ${B};\n}`,
      one: 'pick(flag)',
      all: '[pick(true), pick(false)]',
    },
    {
      name: 'returnsHeld',
      defs: `function pickHeld(flag: boolean) {\n  const held = [${A}, ${B}];\n  return held[flag ? 0 : 1]!;\n}`,
      one: 'pickHeld(flag)',
    },
    {
      name: 'reassigned',
      defs: '',
      one: `(() => {\n    let read = ${A};\n    if (flag) read = ${B};\n    return read;\n  })()`,
    },
    {
      name: 'generic',
      defs: `function same<F>(read: F): F { return read; }\nconst fa = ${A};\nconst fb = ${B};`,
      one: 'same(flag ? fa : fb)',
    },
    {
      name: 'class',
      defs: `abstract class Shown { abstract show(todo: Todo): ReturnType<${kind.fn}>; }\nclass ShowText extends Shown { show(todo: Todo) { return ${kind.a}; } }\nclass ShowDone extends Shown { show(todo: Todo) { return ${kind.b}; } }\nconst shown: Shown[] = [new ShowText(), new ShowDone()];`,
      one: '(flag ? new ShowText() : new ShowDone() as Shown).show',
      all: 'shown.map((each) => each.show)',
    },
    {
      name: 'factory',
      defs: `const makeA = () => ${A};\nconst makeB = () => ${B};`,
      one: '(flag ? makeA : makeB)()',
      all: '[makeA(), makeB()]',
    },
    {
      name: 'conditional',
      defs: `const fa = ${A};\nconst fb = ${B};`,
      one: '(flag ? fa : fb)',
      all: '[flag ? fa : fb]',
    },
    {
      name: 'default',
      defs: `const fb = ${B};\nfunction orText(read: ${fn} = ${A}) { return read; }`,
      one: 'orText(flag ? undefined : fb)',
      all: '[orText(), orText(fb)]',
    },
    // Through a function typed any: on purpose, an import that does not resolve, a name its module does not export, a
    // package declared without types (`untypedModules`). What comes back is any, whatever it holds.
    {
      name: 'anyTyped',
      defs: 'const passAny: any = (value: unknown) => value;',
      one: `passAny(flag ? ${A} : ${B})`,
      all: `passAny([${A}, ${B}])`,
    },
    {
      name: 'unresolved',
      defs: "import { passOn } from './qa-nowhere';",
      one: `passOn(flag ? ${A} : ${B})`,
      all: `passOn([${A}, ${B}])`,
    },
    {
      name: 'noExport',
      defs: "import { qaPassOn } from '../graphql';",
      one: `qaPassOn(flag ? ${A} : ${B})`,
      all: `qaPassOn([${A}, ${B}])`,
    },
    {
      name: 'untypedPackage',
      defs: "import { passOn } from 'qa-untyped';",
      one: `passOn(flag ? ${A} : ${B})`,
      all: `passOn([${A}, ${B}])`,
    },
    {
      name: 'prototype',
      defs: `class Shows { show(todo: Todo) { return ${kind.a}; } }\nexport function patch() { Shows.prototype.show = ${B}; }`,
      one: 'new Shows().show',
      all: '[new Shows().show]',
    },
  ];
}

/** Files the cells' project needs beside them: a package declared without types (`untypedPackage`, `throughCells`). */
export const untypedModules: Record<string, string> = { 'untyped.d.ts': "declare module 'qa-untyped';\n" };

/**
 * The other direction: schema data handed to a function typed any, and what comes back read (`v.text`, `v.done`). Typed
 * any, what comes back is no schema data to the checker, so the reads cannot be followed: both reads, or an error.
 * Forms: on purpose, an import that does not resolve, a name its module does not export, a package declared without types
 * (by name and through a namespace). Shapes: how the data goes in, and where what comes back is read.
 */
export const through: Kind = { name: 'through', a: '', b: '', fn: '', use: (v) => v, expect: [/\btext\b/, /\bdone\b/] };

export function throughCells(): Cell[] {
  const forms = [
    { name: 'anyTyped', defs: 'const keep: any = (value: unknown) => value;' },
    { name: 'unresolved', defs: "import { keep } from './qa-nowhere';" },
    { name: 'noExport', defs: "import { qaKeep as keep } from '../graphql';" },
    { name: 'untypedPackage', defs: "import { keep } from 'qa-untyped';" },
    { name: 'untypedNamespace', defs: "import * as untyped from 'qa-untyped';\nconst keep = untyped.keep;" },
  ];
  const read = (v: string) => `return [${v}.text, ${v}.done];`;
  const shapes = [
    { name: 'value', body: `const v = keep(todo);\n  ${read('v')}` },
    { name: 'callback', body: `const v = keep(() => todo);\n  ${read('v')}` },
    { name: 'list', body: `const v = keep([todo]);\n  ${read('v[0]')}` },
    { name: 'object', body: `const v = keep({ todo });\n  ${read('v.todo')}` },
    { name: 'spread', body: `const v = keep(...[todo]);\n  ${read('v')}` },
    { name: 'deps', body: `const v = keep(() => 1, [todo]);\n  ${read('v')}` },
    { name: 'call', body: `const v = keep.call(undefined, todo);\n  ${read('v')}` },
    { name: 'construct', body: `const v = new keep(todo);\n  ${read('v')}` },
    { name: 'inline', body: 'return [keep(todo).text, keep(todo).done];' },
    {
      name: 'givenBack',
      body: 'const out: unknown[] = [];\n  keep(todo, (t: Todo) => out.push(t.text, t.done));\n  return out;',
    },
    {
      name: 'givenBackAny',
      body: 'const out: unknown[] = [];\n  keep(todo, (t: any) => out.push(t.text, t.done));\n  return out;',
    },
    {
      name: 'givenBackNamed',
      defs: 'const out: unknown[] = [];\nfunction note(t: Todo) {\n  out.push(t.text, t.done);\n}',
      body: 'keep(todo, note);\n  return out;',
    },
    { name: 'awaited', async: true, body: `const v = await keep(todo);\n  ${read('v')}` },
    {
      name: 'hook',
      defs: 'function useKept() {\n  const todo = startQuery().todos({ limit: 1 })[0]!;\n  return keep(() => todo);\n}',
      body: `const v = useKept();\n  ${read('v')}`,
      own: true,
    },
    {
      name: 'helper',
      defs: 'function kept(todo: Todo) {\n  return keep(todo);\n}',
      body: `const v = kept(todo);\n  ${read('v')}`,
    },
  ];
  return forms.flatMap((form) =>
    shapes.map((shape) => {
      const start = shape.own ? '' : '  const todo = startQuery().todos({ limit: 1 })[0]!;\n';
      const source =
        `import { startQuery, type Todo } from '../graphql';\n${form.defs}\n${shape.defs ?? ''}\n\n` +
        `export ${shape.async ? 'async ' : ''}function Cell() {\n${start}  ${shape.body}\n}\n`;
      return { name: `through_${form.name}_${shape.name}`, kind: through, source };
    }),
  );
}

export interface Way {
  name: string;
  /** Module-level helpers the way needs, given the candidates' type. */
  defs?: (fn: string) => string;
  /** The body of `Cell`, given the container and what to do with what a candidate gives (`use`); `todo` is the data. Undefined: the way does not apply. */
  body(c: Container, use: (value: string) => string): string | undefined;
}

export const ways: Way[] = [
  { name: 'direct', body: (c, u) => `return ${u(`(${c.one})(todo)`)};` },
  { name: 'alias', body: (c, u) => `const read = ${c.one};\n  return ${u('read(todo)')};` },
  { name: 'destructure', body: (c, u) => `const { read } = { read: ${c.one} };\n  return ${u('read(todo)')};` },
  { name: 'destructureList', body: (c, u) => `const [read] = [${c.one}];\n  return ${u('read!(todo)')};` },
  { name: 'iterate', body: (c, u) => c.all && `for (const read of ${c.all}) ${u('read(todo)')};` },
  { name: 'spread', body: (c, u) => c.all && `return [...${c.all}].map((read) => ${u('read(todo)')});` },
  { name: 'arrayFrom', body: (c, u) => c.all && `return Array.from(${c.all}).map((read) => ${u('read(todo)')});` },
  { name: 'next', body: (c, u) => c.all && `return ${u(`[...${c.all}][Symbol.iterator]().next().value!(todo)`)};` },
  {
    name: 'iteratorNext',
    body: (c, u) => c.all && `const it = (${c.all})[Symbol.iterator]();\n  return ${u('it.next().value!(todo)')};`,
  },
  { name: 'forEach', body: (c, u) => c.all && `[...${c.all}].forEach((read) => ${u('read(todo)')});` },
  { name: 'ownForEach', body: (c, u) => c.own && `${c.own}.forEach((read) => ${u('read(todo)')});` },
  { name: 'entries', body: (c, u) => c.entries && `for (const [, read] of ${c.entries}) ${u('read(todo)')};` },
  { name: 'call', body: (c, u) => `return ${u(`(${c.one}).call(undefined, todo)`)};` },
  { name: 'bind', body: (c, u) => `return ${u(`(${c.one}).bind(undefined)(todo)`)};` },
  { name: 'optional', body: (c, u) => `return ${u(`(${c.one})?.(todo)`)};` },
  { name: 'held', body: (c, u) => `const holder = { read: ${c.one} };\n  return ${u('holder.read(todo)')};` },
  {
    name: 'helper',
    defs: (fn) => `function apply(read: ${fn}, todo: Todo) { return read(todo); }`,
    body: (c, u) => `return ${u(`apply(${c.one}, todo)`)};`,
  },
  { name: 'returned', body: (c, u) => `const chosen = () => ${c.one};\n  return ${u('chosen()(todo)')};` },
  {
    name: 'returnedGiven',
    defs: (fn) => `function given(read: ${fn}) { return read; }`,
    body: (c, u) => `return ${u(`given(${c.one})(todo)`)};`,
  },
  // A tagged template: a call of its tag with the strings, then each substitution (QA12 #1).
  {
    name: 'tagged',
    body: (c, u) =>
      `const read = ${c.one};\n  const tag = (_strings: TemplateStringsArray, given: Todo) => read(given);\n  return ${u('tag`${todo}`')};`,
  },
];

export interface Cell {
  name: string;
  kind: Kind;
  source: string;
  /** `tsx` for a module that renders (`componentCells`). */
  extension?: 'tsx';
}

export function cells(only?: readonly string[]): Cell[] {
  return kinds
    .filter((kind) => !only?.length || only.includes(kind.name))
    .flatMap((kind) =>
      containersFor(kind).flatMap((c) =>
        ways.flatMap((w) => {
          const body = w.body(c, kind.use);
          if (body === undefined) return [];
          const source = `import { startQuery, type Todo, type User } from '../graphql';\n\n${c.defs}\n${w.defs?.(kind.fn) ?? ''}\n\nexport function Cell(flag: boolean) {\n  const todo = startQuery().todos({ limit: 1 })[0]!;\n  ${body}\n}\n`;
          return [{ name: `${kind.name}_${c.name}_${w.name}`, kind, source }];
        }),
      ),
    );
}

/**
 * What may throw × where it runs (QA12 #2, #3): code of each kind runs before a value that may throw (`1n / divisor`),
 * in the cell, in a function the cell calls, in the default of a parameter of one, in a ring of two. The query computes
 * the value where it starts, ahead of the code: where the code may throw (`throwing`), its error would be replaced by the
 * value's, so the compiler must refuse the cell (TACTIQL1015); where it cannot (`quiet`, the same kinds on what they cannot
 * throw on), it must compile. A throwing cell that compiles is a kind of code the throw rule does not know.
 */
export interface ThrowKind {
  name: string;
  /** The type of `value`. */
  type: string;
  /** Statements that use `value`. */
  code: string;
}

export const throwingKinds: ThrowKind[] = [
  { name: 'in', type: '{ n: number } | number', code: "void ('n' in (value as object));" },
  { name: 'instanceof', type: 'object', code: 'void (value instanceof Date);' },
  { name: 'template', type: '{ toString(): string }', code: 'void `${value}`;' },
  { name: 'unaryPlus', type: '{ valueOf(): number }', code: 'void +value;' },
  { name: 'looseEquals', type: 'object | number', code: 'void (value == 1);' },
  { name: 'objectPattern', type: '{ x: number } | null', code: 'const { x } = value!;\n  void x;' },
  { name: 'arrayPattern', type: 'Iterable<number>', code: 'const [first] = value;\n  void first;' },
  { name: 'spread', type: 'Iterable<number>', code: 'void [...value];' },
  { name: 'forOf', type: 'Iterable<number>', code: 'for (const _ of value) break;' },
  { name: 'delete', type: '{ x?: number }', code: 'delete value.x;' },
  { name: 'bigintPower', type: 'bigint', code: 'void (2n ** value);' },
  { name: 'libraryCall', type: 'string', code: 'void JSON.parse(value);' },
];

export const quietKinds: ThrowKind[] = [
  { name: 'template', type: 'string', code: 'void `${value}`;' },
  { name: 'spread', type: 'readonly number[]', code: 'void [...value];' },
  { name: 'setSpread', type: 'Set<number>', code: 'void [...value];' },
  { name: 'forOf', type: 'readonly number[]', code: 'for (const _ of value) break;' },
  { name: 'mapForOf', type: 'Map<string, number>', code: 'for (const [key, n] of value) void [key, n];' },
  { name: 'objectPattern', type: '{ x: number }', code: 'const { x } = value;\n  void x;' },
  { name: 'tuplePattern', type: '[number, string]', code: 'const [n, s] = value;\n  void [n, s];' },
  { name: 'nullEquals', type: '{ x: number } | null', code: 'void (value == null);' },
  { name: 'arithmetic', type: 'number', code: 'void (value * 2 + 1 > 3);' },
  { name: 'stringPlus', type: 'string', code: 'void (value + 1);' },
  { name: 'objectSpread', type: '{ x: number }', code: 'void { ...value };' },
  { name: 'not', type: 'unknown', code: 'void (!value && typeof value);' },
];

/** Where the code runs: `defs` (module level) and the cell's statements, for a kind of code. */
const throwPlaces: { name: string; defs: (k: ThrowKind) => string; body: string }[] = [
  { name: 'direct', defs: () => '', body: 'CODE' },
  { name: 'helper', defs: (k) => `function helper(value: ${k.type}) {\n  ${k.code}\n}`, body: 'helper(value);' },
  {
    name: 'default',
    defs: (k) =>
      `function helper(value: ${k.type}) {\n  ${k.code}\n  return 0;\n}\nfunction withDefault(value: ${k.type}, done = helper(value)) {\n  return done;\n}`,
    body: 'withDefault(value);',
  },
  {
    name: 'ring',
    defs: (k) =>
      `function ringA(value: ${k.type}, depth: number): void {\n  if (depth > 0) ringB(value, depth - 1);\n  else {\n    ${k.code}\n  }\n}\nfunction ringB(value: ${k.type}, depth: number): void {\n  ringA(value, depth);\n}`,
    body: 'ringA(value, 1);',
  },
];

export const throwing: Kind = { name: 'throwing', a: '', b: '', fn: '', use: (v) => v, expect: [] };
export const quiet: Kind = { name: 'quiet', a: '', b: '', fn: '', use: (v) => v, expect: [] };

export function throwCells(): Cell[] {
  return (
    [
      [throwing, throwingKinds],
      [quiet, quietKinds],
    ] as const
  ).flatMap(([kind, list]) =>
    list.flatMap((k) =>
      throwPlaces.map((place) => ({
        name: `${kind.name}_${k.name}_${place.name}`,
        kind,
        source:
          `import { startQuery } from '../graphql';\n\n${place.defs(k)}\n\n` +
          `export function Cell(value: ${k.type}, divisor: bigint) {\n  const q = startQuery();\n  ${place.body.replace('CODE', k.code)}\n` +
          '  return q.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length;\n}\n',
      })),
    ),
  );
}

/**
 * Who writes × how the writer is reached: the same containers holding two callbacks that write the object they are given
 * (`A` the `n` of it, `B` its `m`), the same ways running one (or each) on the cell's `target`, and one of the two values
 * read as an argument of the query started before (`_n`, `_m`: a cell each). Whichever candidate runs may write it, so
 * the value sent may be stale: the compiler must refuse the program. A cell that compiles is a writer it did not see.
 */
export const writes: Kind = {
  name: 'writes',
  a: 'void ((todo as Box).n += 1)',
  b: 'void ((todo as Box).m += 1)',
  fn: '(todo: Todo) => void',
  use: (v) => v,
  expect: [],
};

export function writeCells(): Cell[] {
  return containersFor(writes).flatMap((c) =>
    ways.flatMap((w) => {
      const body = w.body(c, writes.use);
      if (body === undefined) return [];
      // The way runs the writer on `target` (its `todo`), and goes on: the read comes after.
      const runs = body.replace(/(^|\n  )return /g, '$1void ').replace(/\btodo\b/g, 'target');
      return ['n', 'm'].map((name) => ({
        name: `writes_${c.name}_${w.name}_${name}`,
        kind: writes,
        source:
          `import { startQuery, type Todo, type User } from '../graphql';\n\ntype Box = Todo & { n: number; m: number };\n${c.defs}\n${w.defs?.(writes.fn) ?? ''}\n\n` +
          `export function Cell(flag: boolean, target: Box) {\n  const q = startQuery();\n  ${runs}\n  return q.todos({ limit: target.${name} }).length;\n}\n`,
      }));
    }),
  );
}

/**
 * The candidates as components the cell renders: the same containers, with the axes the QA rounds found one at a time.
 * How the component is made and reads (`readers`): a function, `memo()`, `forwardRef()`, `lazy()` of a module of its own
 * (`componentModules`), the data handed through a context, rendered inside `<Later>`, a component that asks for the todo
 * again by its key (`startQuery(todo)`). How the cell renders the one it holds (`renderWays`): by a name, each of a list,
 * as a member (`<holder.Read />`), through a component it is handed to. Its document (or the one `startQuery(todo)` makes)
 * must have both reads, or the compiler must refuse it.
 */
export const renders: Kind = {
  name: 'renders',
  a: 'todo.text',
  b: 'String(todo.done)',
  fn: 'typeof A',
  use: (v) => v,
  expect: [/\btext\b/, /\bdone\b/],
};

/** The modules `lazy()` loads in `componentCells`, beside the cells. */
export const componentModules: Record<string, string> = {
  'readerText.tsx':
    "import type { Todo } from '../graphql';\nexport default function ReaderText({ todo }: { todo: Todo }) {\n  return <span>{todo.text}</span>;\n}\n",
  'readerDone.tsx':
    "import type { Todo } from '../graphql';\nexport default function ReaderDone({ todo }: { todo: Todo }) {\n  return <span>{String(todo.done)}</span>;\n}\n",
};

interface Reader {
  name: string;
  defs: string;
  /** The element that renders a component (`Read`, `holder.Read`) with the data. */
  element?: (tag: string) => string;
}

const component = (name: string, read: string, make = (fn: string) => fn) =>
  `const ${name} = ${make(`({ todo }: { todo: Todo }) => <span>{${read}}</span>`)};`;

export const readers: Reader[] = [
  { name: 'plain', defs: `${component('A', renders.a)}\n${component('B', renders.b)}` },
  {
    name: 'memo',
    defs: `${component('A', renders.a, (fn) => `memo(${fn})`)}\n${component('B', renders.b, (fn) => `memo(${fn})`)}`,
  },
  {
    name: 'forwardRef',
    defs: ['A', 'B']
      .map(
        (name) =>
          `const ${name} = forwardRef(({ todo }: { todo: Todo }, ref: unknown) => <span ref={ref}>{${name === 'A' ? renders.a : renders.b}}</span>);`,
      )
      .join('\n'),
  },
  {
    name: 'lazy',
    defs: "const A = lazy(() => import('./readerText'));\nconst B = lazy(() => import('./readerDone'));",
  },
  {
    name: 'context',
    defs:
      'const Shown = createContext<Todo | null>(null);\n' +
      `function A() {\n  const todo = useContext(Shown)!;\n  return <span>{${renders.a}}</span>;\n}\n` +
      `function B() {\n  const todo = useContext(Shown)!;\n  return <span>{${renders.b}}</span>;\n}`,
    element: (tag) => `<Shown.Provider value={todo}><${tag} /></Shown.Provider>`,
  },
  {
    name: 'later',
    defs: `${component('A', renders.a)}\n${component('B', renders.b)}`,
    element: (tag) => `<Later pending="…"><${tag} todo={todo} /></Later>`,
  },
  {
    name: 'again',
    defs: ['A', 'B']
      .map(
        (name) =>
          `function ${name}({ todo }: { todo: Todo }) {\n  const more = startQuery(todo);\n  return <span>{${name === 'A' ? 'more.text' : 'String(more.done)'}}</span>;\n}`,
      )
      .join('\n'),
  },
];

export const renderWays: {
  name: string;
  defs?: (element: (tag: string) => string) => string;
  body(c: Container, element: (tag: string) => string): string | undefined;
}[] = [
  { name: 'direct', body: (c, element) => `const Read = ${c.one};\n  return ${element('Read')};` },
  { name: 'each', body: (c, element) => c.all && `return [...${c.all}].map((Read) => ${element('Read')});` },
  { name: 'member', body: (c, element) => `const holder = { Read: ${c.one} };\n  return ${element('holder.Read')};` },
  {
    name: 'handed',
    defs: (element) =>
      `function Show({ Read, todo }: { Read: typeof A; todo: Todo }) {\n  return ${element('Read')};\n}`,
    body: (c) => `return <Show Read={${c.one}} todo={todo} />;`,
  },
];

/** Containers whose candidates are values (not methods written with the reads): those a component can be held in. */
const COMPONENT_CONTAINERS = new Set([
  'object',
  'array',
  'map',
  'set',
  'generator',
  'iterable',
  'destructuredParam',
  'eitherObject',
  'returns',
  'returnsHeld',
  'reassigned',
  'generic',
  'factory',
  'conditional',
  'default',
  'anyTyped',
  'unresolved',
  'noExport',
  'untypedPackage',
]);

export function componentCells(): Cell[] {
  const containers = containersFor(renders, { A: 'A', B: 'B', fn: 'typeof A' }).filter((c) =>
    COMPONENT_CONTAINERS.has(c.name),
  );
  return readers.flatMap((reader) => {
    const element = reader.element ?? ((tag: string) => `<${tag} todo={todo} />`);
    return containers.flatMap((c) =>
      renderWays.flatMap((way) => {
        const body = way.body(c, element);
        if (body === undefined) return [];
        const source =
          "import { Later, startQuery, type Todo } from '../graphql';\n" +
          "import { createContext, forwardRef, lazy, memo, useContext } from 'react';\n\n" +
          `${reader.defs}\n${c.defs}\n${way.defs?.(element) ?? ''}\n\n` +
          `export function Cell({ flag }: { flag: boolean }) {\n  const todo = startQuery().todos({ limit: 1 })[0]!;\n  ${body}\n}\n`;
        return [
          { name: `renders_${reader.name}_${c.name}_${way.name}`, kind: renders, source, extension: 'tsx' as const },
        ];
      }),
    );
  });
}

/**
 * A mutation's promise (QA12 #4, #5): how it is held (`holders`: the call itself, a const, a function returning it, either
 * side of a conditional, a type assertion, `Promise.all([...])`) × how its result is read (`promiseReads`). Awaited, in
 * `.then` or `['then']`, the result's `author { name }` is selected; read off the promise itself it is undefined at run
 * time, so TACTIQL1350 refuses it. No cell may compile with neither.
 */
export const promised: Kind = {
  name: 'promise',
  a: '',
  b: '',
  fn: '',
  use: (v) => v,
  expect: [/\bauthor\b[^}]*\bname\b/],
};

export function promiseCells(): (Cell & { awaited: boolean })[] {
  const holders = [
    { name: 'call', promise: 'mutation.addTodo({ text })' },
    { name: 'const', defs: 'const pending = mutation.addTodo({ text });', promise: 'pending' },
    { name: 'returned', defs: 'const send = () => mutation.addTodo({ text });', promise: 'send()' },
    {
      name: 'returnedBlock',
      defs: 'function send() {\n    return mutation.addTodo({ text });\n  }',
      promise: 'send()',
    },
    { name: 'conditional', promise: "(flag ? mutation.addTodo({ text }) : mutation.addTodo({ text: 'other' }))" },
    { name: 'asserted', promise: '(mutation.addTodo({ text }) as Promise<Todo>)' },
    { name: 'all', promise: 'Promise.all([mutation.addTodo({ text })])', index: '[0]!' },
  ];
  const reads = [
    {
      name: 'member',
      awaited: false,
      body: (p: string, i: string) => `// @ts-expect-error: read off the promise\n  return ${p}${i}.author?.name;`,
    },
    {
      name: 'bracket',
      awaited: false,
      body: (p: string, i: string) => `// @ts-expect-error: read off the promise\n  return ${p}${i}['author']?.name;`,
    },
    {
      name: 'pattern',
      awaited: false,
      body: (p: string, i: string) =>
        i
          ? `// @ts-expect-error: read off the promise\n  const [{ author }] = ${p};\n  return author?.name;`
          : `// @ts-expect-error: read off the promise\n  const { author } = ${p};\n  return author?.name;`,
    },
    { name: 'awaited', awaited: true, body: (p: string, i: string) => `return (await ${p})${i}.author?.name;` },
    {
      name: 'separate',
      awaited: true,
      body: (p: string, i: string) => `const result = await ${p};\n  return result${i}.author?.name;`,
    },
    {
      name: 'awaitedPattern',
      awaited: true,
      body: (p: string, i: string) =>
        i
          ? `const [{ author }] = await ${p};\n  return author?.name;`
          : `const { author } = await ${p};\n  return author?.name;`,
    },
    {
      name: 'then',
      awaited: true,
      body: (p: string, i: string) => `return ${p}.then((result) => result${i}.author?.name);`,
    },
    {
      name: 'bracketThen',
      awaited: true,
      body: (p: string, i: string) => `return ${p}['then']((result) => result${i}.author?.name);`,
    },
  ];
  return holders.flatMap((holder) =>
    reads.map((read) => ({
      name: `promise_${holder.name}_${read.name}`,
      kind: promised,
      awaited: read.awaited,
      source:
        "import { startMutation, type Todo } from '../graphql';\n\n" +
        `export async function Cell(flag: boolean, text: string) {\n  const mutation = startMutation();\n  ${holder.defs ? `${holder.defs}\n  ` : ''}${read.body(holder.promise, holder.index ?? '')}\n}\n`,
    })),
  );
}

/**
 * The object `startQuery(object)` asks again (QA12 #9 and the union question), written each way a component may hold it: a
 * prop, a member, an element, in parentheses, asserted, either side of `?:` and `??`; and a union whose members all
 * implement Node. The query it makes selects what is read of the result, or the compiler refuses.
 */
export const asked: Kind = { name: 'again', a: '', b: '', fn: '', use: (v) => v, expect: [/\btext\b/, /\bdone\b/] };

export function againCells(): Cell[] {
  const forms = [
    { name: 'prop', object: 'todo' },
    { name: 'member', object: 'holder.todo' },
    { name: 'element', object: "holder['todo']" },
    { name: 'heldMember', defs: 'const held = { todo };', object: 'held.todo' },
    { name: 'heldElement', defs: 'const held = { todo };', object: "held['todo']" },
    { name: 'heldConditional', defs: 'const held = { todo };', object: '(flag ? todo : held.todo)' },
    { name: 'list', object: 'todos[0]!' },
    { name: 'parenthesized', object: '(todo)' },
    { name: 'asserted', object: '(todo as Todo)' },
    { name: 'nonNull', object: 'other!' },
    { name: 'conditional', object: '(flag ? todo : holder.todo)' },
    { name: 'nullish', object: '(other ?? todo)' },
  ];
  const props =
    '{ todo, todos, other, holder, flag }: { todo: Todo; todos: Todo[]; other: Todo | null; holder: { todo: Todo }; flag: boolean }';
  const cells: Cell[] = forms.map((form: { name: string; object: string; defs?: string }) => ({
    name: `again_${form.name}`,
    kind: asked,
    extension: 'tsx',
    source:
      "import { startQuery, type Todo } from '../graphql';\n\n" +
      `export function Cell(${props}) {\n  ${form.defs ? `${form.defs}\n  ` : ''}const more = startQuery(${form.object});\n  return <span>{more.text}{String(more.done)}</span>;\n}\n`,
  }));
  cells.push({
    name: 'again_union',
    kind: { ...asked, expect: [/on Todo[^}]*\btext\b/, /on User[^}]*\bname\b/] },
    extension: 'tsx',
    source:
      "import { startQuery, type SearchResult } from '../graphql';\n\n" +
      "export function Cell({ item }: { item: SearchResult }) {\n  const more = startQuery(item);\n  return <span>{more.__typename === 'Todo' ? more.text : more.name}</span>;\n}\n",
  });
  return cells;
}

/**
 * The data copied on its way (AP-b's silent miss: `<Show todo={{ ...todo, extra: 1 }} />` selected only `id`). How the
 * copy is made (`copyTransforms`: none, a spread, with a member added or written over, the rest of a destructuring, copies
 * made by `map`, after `filter`, a spread list, `Object.assign`, `structuredClone`), written inline or held in a const, ×
 * where it is handed on (`handings`: a JSX prop, of a `memo()` component too, spread props, children, a context, a call,
 * the component called, a function's return, a hook's return). What the copy is read for there (`text`, `done`) must be in
 * the document, or the compiler must refuse it.
 */
export const copies: Kind = { name: 'copies', a: '', b: '', fn: '', use: (v) => v, expect: [/\btext\b/, /\bdone\b/] };
/**
 * The same cells where the copy is read for a field of an object it holds (`author?.name`), as in AP-b's probe. (`name`
 * may be selected in a fragment on User; Todo has no `name` of its own.)
 */
export const nestedCopies: Kind = { ...copies, expect: [/\btext\b/, /\bname\b/] };

export const copyTransforms: { name: string; before?: string; copy: string }[] = [
  { name: 'none', copy: 'todo' },
  { name: 'spread', copy: '{ ...todo }' },
  { name: 'spreadExtra', copy: '{ ...todo, extra: 1 }' },
  { name: 'spreadOverride', copy: "{ ...todo, id: 'mine' }" },
  { name: 'rest', before: 'const { id: _id, ...rest } = todo;', copy: 'rest' },
  { name: 'mapCopies', copy: 'todos.map((t) => ({ ...t }))[0]!' },
  { name: 'filterMap', copy: 'todos.filter(Boolean).map((t) => ({ ...t, extra: 1 }))[0]!' },
  { name: 'arraySpread', copy: '[...todos][0]!' },
  { name: 'assign', copy: 'Object.assign({}, todo)' },
  { name: 'clone', copy: 'structuredClone(todo)' },
];

/** How the place the copy goes types it: the fields it reads of Todo, or Todo with what the copy adds. */
const rowTypes = [
  {
    name: 'picked',
    scalar: "Pick<Todo, 'text' | 'done'> & { extra?: number }",
    nested: "Pick<Todo, 'text' | 'author'> & { extra?: number }",
  },
  { name: 'whole', scalar: 'Todo & { extra?: number }', nested: 'Todo & { extra?: number }' },
];
const readsOf = {
  scalar: (read: string) => `${read}.text}{String(${read}.done)`,
  nested: (read: string) => `${read}.text}{${read}.author?.name`,
};

/** Where the copy goes: `defs` beside the cell, `body` given the copy's expression (and the statements that make it). */
export const handings: {
  name: string;
  defs: (shows: (read: string) => string) => string;
  body: (copy: string, before: string, shows: (read: string) => string) => string;
}[] = [
  {
    name: 'jsxProp',
    defs: (shows) => `function Show({ todo }: { todo: Row }) {\n  return ${shows('todo')};\n}`,
    body: (copy) => `return <Show todo={${copy}} />;`,
  },
  {
    name: 'jsxPropMemo',
    defs: (shows) => `const Show = memo(function Show({ todo }: { todo: Row }) {\n  return ${shows('todo')};\n});`,
    body: (copy) => `return <Show todo={${copy}} />;`,
  },
  {
    name: 'jsxSpread',
    defs: (shows) => `function Show(props: Row) {\n  return ${shows('props')};\n}`,
    body: (copy) => `return <Show {...${copy}} />;`,
  },
  {
    name: 'children',
    defs: (shows) => `function Show({ children }: { children: Row }) {\n  return ${shows('children')};\n}`,
    body: (copy) => `return <Show>{${copy}}</Show>;`,
  },
  {
    name: 'context',
    defs: (shows) =>
      `const Shown = createContext<Row | null>(null);\nfunction Show() {\n  const row = useContext(Shown)!;\n  return ${shows('row')};\n}`,
    body: (copy) => `return <Shown.Provider value={${copy}}><Show /></Shown.Provider>;`,
  },
  {
    name: 'call',
    defs: (shows) => `function show(row: Row) {\n  return ${shows('row')};\n}`,
    body: (copy) => `return show(${copy});`,
  },
  {
    name: 'componentCalled',
    defs: (shows) => `function Show({ todo }: { todo: Row }) {\n  return ${shows('todo')};\n}`,
    body: (copy) => `return Show({ todo: ${copy} });`,
  },
  {
    name: 'returned',
    defs: () => '',
    body: (copy, before, shows) =>
      `const give = (todo: Todo, todos: readonly Todo[]): Row => {\n    void todos;\n    ${before}\n    return ${copy};\n  };\n  const row = give(todo, todos);\n  return ${shows('row')};`,
  },
  {
    name: 'hook',
    defs: () => '',
    body: (copy, before, shows) =>
      `const row = useRow(todo, todos);\n  return ${shows('row')};\n}\nfunction useRow(todo: Todo, todos: readonly Todo[]): Row {\n  void todos;\n  ${before}\n  return ${copy};`,
  },
];

export function copyCells(): Cell[] {
  return (['scalar', 'nested'] as const).flatMap((read) =>
    rowTypes.flatMap((rowType) =>
      copyTransforms.flatMap((transform) =>
        (transform.name === 'none' ? [false] : [false, true]).flatMap((held) =>
          handings.map((handing) => {
            const shows = (of: string) => `<span>{${readsOf[read](of)}}</span>`;
            const inside = handing.name === 'returned' || handing.name === 'hook';
            const before = [transform.before ?? '', held ? `const copy = ${transform.copy};` : '']
              .filter(Boolean)
              .join('\n  ');
            const copy = held ? 'copy' : transform.copy;
            const body = inside
              ? handing.body(copy, before, shows)
              : `${before ? `${before}\n  ` : ''}${handing.body(copy, '', shows)}`;
            const source =
              "import { startQuery, type Todo } from '../graphql';\nimport { createContext, memo, useContext } from 'react';\n\n" +
              `type Row = ${rowType[read]};\n${handing.defs(shows)}\n\nexport function Cell({ flag }: { flag: boolean }) {\n  void flag;\n  const todos = startQuery().todos({ limit: 1 });\n  const todo = todos[0]!;\n  ${body}\n}\n`;
            const name = `copies_${read}_${rowType.name}_${transform.name}${held ? 'Held' : ''}_${handing.name}`;
            return { name, kind: read === 'scalar' ? copies : nestedCopies, source, extension: 'tsx' as const };
          }),
        ),
      ),
    ),
  );
}
