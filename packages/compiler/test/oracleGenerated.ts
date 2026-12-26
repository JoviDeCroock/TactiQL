/**
 * Programs for the oracle, generated from a seed (oracleGenerated.test.ts): where the matrix (oracleCells.ts) crosses two
 * axes at a time, a generated program draws one value of each and chains them. Schema data comes from a source, may be
 * copied (`copyTransforms`), is typed where it is received (`Row`), travels through one to three components, each
 * written in its own way and handing it on in its own way, and the last reads two of its fields in one of several forms.
 * Up to two flags choose at run time: which field the last component reads, and whether the copy or the data itself
 * travels. The document must have both reads, or the compiler must refuse the program; the run's reads are judged as the
 * matrix's are.
 */
import { copyTransforms } from './oracleCells.ts';

/** mulberry32: the same numbers for a seed on every machine. */
export function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Where the data comes from: `todo` and `todos` in `Cell`, or the element `Cell` maps each todo to. */
const sources: readonly { name: string; setup: string; wrap: (element: string, before: string) => string }[] = [
  {
    name: 'listItem',
    setup: 'const todos = startQuery().todos({ limit: 1 });\n  const todo = todos[0]!;',
    wrap: (element: string) => `return ${element};`,
  },
  {
    name: 'underField',
    setup: 'const todos = startQuery().viewer!.todos;\n  const todo = todos[0]!;',
    wrap: (element: string) => `return ${element};`,
  },
  {
    name: 'mapped',
    setup: 'const todos = startQuery().todos({ limit: 2 });',
    wrap: (element: string, before: string) =>
      `return <>{todos.map((todo) => {\n    ${before}\n    return <span key={todo.id}>{${element}}</span>;\n  })}</>;`,
  },
];

/** What the last component reads of the data, and what the document must have for it. */
const reads = {
  scalar: {
    fields: ['text', 'done'],
    paths: [['text'], ['done']],
    first: (row: string) => `${row}.text`,
    second: (row: string) => `String(${row}.done)`,
    named: ['text', 'String(done)'],
    expect: [/\btext\b/, /\bdone\b/],
  },
  nested: {
    fields: ['text', 'author'],
    paths: [['text'], ['author', 'name']],
    first: (row: string) => `${row}.text`,
    second: (row: string) => `${row}.author?.name`,
    named: ['text', 'author?.name'],
    expect: [/\btext\b/, /\bauthor\b[^}]*\bname\b/],
  },
} as const;

type Read = (typeof reads)[keyof typeof reads];
/** `'author.name'`, as a library takes a path. */
const dotted = (path: readonly string[]) => `'${path.join('.')}'`;
/** `['author', 'name']`. */
const listed = (path: readonly string[]) => `[${path.map((key) => `'${key}'`).join(', ')}]`;
const lodash = "import { get } from 'lodash';";
const table = "import { createColumnHelper, getCoreRowModel, useReactTable, type ColumnDef } from 'tanstack-table-v8';";
/** A table made of `columns` and the row: what it reads of the row is the library's. */
const tabled = (row: string) =>
  `<span>{String(useReactTable({ data: [${row}], columns, getCoreRowModel: getCoreRowModel() }))}</span>`;

/** The forms of the last component's reads; `flag` reads one or the other. */
const readForms: {
  name: string;
  flagged?: true;
  imports?: string;
  body: (read: Read, row: string) => { defs?: string; element: string };
}[] = [
  { name: 'both', body: (read, row) => ({ element: `<span>{${read.first(row)}}{${read.second(row)}}</span>` }) },
  {
    name: 'flagged',
    flagged: true,
    body: (read, row) => ({ element: `<span>{flag ? ${read.first(row)} : ${read.second(row)}}</span>` }),
  },
  {
    name: 'destructured',
    body: (read, row) => ({
      element: `(() => {\n    const { ${read.fields.join(', ')} } = ${row};\n    return <span>{${read.named[0]}}{${read.named[1]}}</span>;\n  })()`,
    }),
  },
  {
    name: 'helper',
    body: (read, row) => ({
      defs: `function label(row: Row) {\n  return [${read.first('row')}, ${read.second('row')}].join(' ');\n}`,
      element: `<span>{label(${row})}</span>`,
    }),
  },
  // Reads the compiler does not follow: a library given the row and a path, a table given columns (QA20a). The program
  // must be refused, or the document must have both fields all the same. (In the run a package is a stub that gives back
  // what it is given: the values are not rendered, only their type.)
  {
    name: 'libraryPath',
    imports: lodash,
    body: (read, row) => ({
      element: `<span>{typeof get(${row}, ${dotted(read.paths[0])})}{typeof get(${row}, ${dotted(read.paths[1])})}</span>`,
    }),
  },
  {
    name: 'libraryList',
    imports: lodash,
    body: (read, row) => ({
      element: `<span>{typeof get(${row}, ${listed(read.paths[0])})}{typeof get(${row}, ${listed(read.paths[1])})}</span>`,
    }),
  },
  {
    name: 'columnKey',
    imports: table,
    body: (read, row) => ({
      defs: `const columns: ColumnDef<Row>[] = [{ accessorKey: ${dotted(read.paths[0])} }, { accessorKey: ${dotted(read.paths[1])} }];`,
      element: tabled(row),
    }),
  },
  {
    name: 'columnCell',
    imports: `${lodash}\n${table}`,
    body: (read, row) => ({
      defs: `const columns: ColumnDef<Row>[] = [{ id: 'both', cell: ({ row }) => [get(row.original, ${listed(read.paths[0])}), get(row.original, ${listed(read.paths[1])})].join(' ') }];`,
      element: tabled(row),
    }),
  },
  {
    name: 'columnAccessor',
    imports: `${lodash}\n${table}`,
    body: (read, row) => ({
      defs: `const helper = createColumnHelper<Row>();\nconst columns = [helper.accessor((row) => [get(row, ${dotted(read.paths[0])}), get(row, ${dotted(read.paths[1])})].join(' '), { id: 'both' })];`,
      element: tabled(row),
    }),
  },
  // The same through lodash's namespace and a list of keys (`_.get(row, ['author', 'name'])`). (A namespace, not the default
  // import: in the run a package's default export is a function with no members.)
  {
    name: 'columnAccessorKeys',
    imports: `import * as _ from 'lodash';\n${table}`,
    body: (read, row) => ({
      defs: `const helper = createColumnHelper<Row>();\nconst columns = [helper.accessor((row) => [_.get(row, ${listed(read.paths[0])}), _.get(row, ${listed(read.paths[1])})].join(' '), { id: 'both' })];`,
      element: tabled(row),
    }),
  },
];

/**
 * How the place that receives the data types it. What a copy adds (`extra`, an `id` of its own) is in each; a copy
 * without `id` (`rest`) is received without it.
 */
const receivers: { name: string; type: (read: keyof typeof reads, withoutId: boolean) => string }[] = [
  {
    name: 'whole',
    type: (_read, withoutId) => (withoutId ? "Omit<Todo, 'id'> & { extra?: number }" : 'Todo & { extra?: number }'),
  },
  {
    name: 'picked',
    type: (read) =>
      `Pick<Todo, ${reads[read].fields.map((field) => `'${field}'`).join(' | ')}> & { extra?: number; id?: string }`,
  },
  {
    name: 'omitted',
    type: (_read, withoutId) => `Omit<Todo, ${withoutId ? "'id' | " : ''}'note' | 'comments'> & { extra?: number }`,
  },
  {
    name: 'structural',
    type: (read) =>
      read === 'scalar'
        ? '{ text: string; done: boolean; extra?: number; id?: string }'
        : '{ text: string; author?: { name: string } | null; extra?: number; id?: string }',
  },
];

/**
 * How a component is written: `name`, its props `Props`, its body an element given `todo` and `flag` (or `props`).
 * `compare` is what memo's comparator compares, for the step that has one.
 */
const steps: {
  name: string;
  callable: boolean;
  define: (name: string, params: string, body: string, compare: string) => string;
}[] = [
  {
    name: 'function',
    callable: true,
    define: (name, params, body) => `function ${name}(${params}: Props) {\n  return ${body};\n}`,
  },
  { name: 'fc', callable: true, define: (name, params, body) => `const ${name}: FC<Props> = (${params}) => ${body};` },
  {
    name: 'forwardRef',
    callable: false,
    define: (name, params, body) =>
      `const ${name} = forwardRef<HTMLSpanElement, Props>((${params}, ref) => <span ref={ref}>{${body}}</span>);`,
  },
  {
    name: 'callSignature',
    callable: true,
    define: (name, params, body) =>
      `interface ${name}Type {\n  (props: Props): ReactNode | Promise<ReactNode>;\n}\nconst ${name}: ${name}Type = (${params}) => ${body};`,
  },
  {
    name: 'memo',
    callable: false,
    define: (name, params, body) =>
      `const ${name} = memo(function ${name}Inner(${params}: Props) {\n  return ${body};\n});`,
  },
  {
    name: 'aliased',
    callable: false,
    define: (name, params, body) =>
      `const ${name}Wrapped = memo((${params}: Props) => ${body});\nconst ${name} = ${name}Wrapped;`,
  },
  // memo with a comparator: React calls it with the props, out of the compiler's sight (QA20a 126).
  {
    name: 'memoCompared',
    callable: false,
    define: (name, params, body, compare) =>
      `const ${name} = memo(function ${name}Inner(${params}: Props) {\n  return ${body};\n}, (before, after) => ${compare});`,
  },
  // A class component whose field renders from `this.props` (QA20a 127).
  {
    name: 'classField',
    callable: false,
    define: (name, params, body) => {
      const view =
        params === 'props'
          ? body.replace(/\{\.\.\.props\}/g, '{...this.props}')
          : `{\n    const ${params} = this.props;\n    return ${body};\n  }`;
      return `class ${name} extends Component<Props> {\n  view = () => ${view};\n  render() {\n    return this.view();\n  }\n}`;
    },
  },
];

/**
 * Where the last component takes the data out of what it is given: in its parameter, or from its props object in a
 * declaration written below a function that reads it (`ahead`; a prop typed with some of a schema type's fields was let
 * through once its uses above that declaration went unlooked at). Not a class's: its view reads `this.props`.
 */
const bindings = ['parameter', 'ahead'] as const;

/**
 * A function of the project generic in the data between the last component and its reads: given the data (`view(todo,
 * ...)`) or a function that returns it (`view(() => todo, ...)`), typed by a type parameter that names no schema type
 * (`<T>`, `<T extends object>`), reading it in its body: by keys the component passes (`row[first]`, of the scalar read
 * only: an object read by key is no string), by the paths a library is given (`get(row, 'author.name')`), or whole
 * (`for...in`, which the compiler must refuse; not `JSON.stringify`, which in the run walks the data without end, nor
 * `Object.keys`, which takes no `T`). `none`: the read form reads in the component.
 */
const helpers = ['none', 'none', 'none', 'none', 'none', 'none', 'given', 'made'] as const;
const helperBounds = ['T', 'T extends object'] as const;
const helperSinks: {
  name: string;
  body: (read: Read, row: string) => string;
  args: (read: Read) => string;
  params: string;
}[] = [
  {
    name: 'key',
    params: 'first: keyof T, second: keyof T',
    args: (read) => `'${read.fields[0]}', '${read.fields[1]}'`,
    body: (_read, row) => `String(${row}[first]) + String(${row}[second])`,
  },
  {
    name: 'whole',
    params: '',
    args: () => '',
    body: (_read, row) =>
      `(() => {\n    let keys = '';\n    for (const key in ${row}) keys += key;\n    return keys;\n  })()`,
  },
  {
    name: 'path',
    params: '',
    args: () => '',
    body: (read, row) => `typeof get(${row}, ${dotted(read.paths[0])}) + typeof get(${row}, ${dotted(read.paths[1])})`,
  },
];

/** How a component hands the data to the next: as a prop, its props spread, or calling it. */
const handings: { name: string; params: string; element: (next: string, callable: boolean) => string | undefined }[] = [
  { name: 'prop', params: '{ todo, flag }', element: (next) => `<${next} todo={todo} flag={flag} />` },
  { name: 'spread', params: 'props', element: (next) => `<${next} {...props} />` },
  {
    name: 'called',
    params: '{ todo, flag }',
    element: (next, callable) => (callable ? `${next}({ todo, flag })` : undefined),
  },
];

export interface Generated {
  seed: number;
  name: string;
  source: string;
  /** What the document must have, unless the compiler refuses the program. */
  expect: readonly RegExp[];
  /** The value drawn on each axis, for the grid. */
  axes: Record<string, string>;
}

/** The program of a seed. */
export function generate(seed: number): Generated {
  const random = generator(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  const source = pick(sources);
  const read = pick(['scalar', 'nested'] as const);
  const transform = pick(copyTransforms);
  const receiver = pick(receivers);
  const form = pick(readForms);
  const count = 1 + Math.floor(random() * 3);
  const chain = Array.from({ length: count }, () => pick(steps));
  // Each component but the last hands the data on; a call only to one that is a function. Inside an element (`forwardRef`)
  // the call's result is a child, which an FC's result (`ReactNode | Promise<ReactNode>`), or one that returns it, may
  // not be: a forwardRef component hands on as an element.
  // A class's render may not return a call's result either.
  const callableIn = (index: number) =>
    chain[index + 1]!.callable && chain[index]!.name !== 'forwardRef' && chain[index]!.name !== 'classField';
  const handed = chain.slice(0, -1).map((_, index) => {
    const callable = callableIn(index);
    const options = handings.filter((handing) => handing.element('Next', callable) !== undefined);
    return pick(options);
  });
  // The flag that chooses whether the copy or the data travels; the read form's own flag is the other.
  const pathFlag = transform.name !== 'none' && random() < 0.5;
  // Drawn last, so that a seed's other axes are what they were before it was added.
  const drawn = pick(bindings);
  const binding = chain.at(-1)!.name === 'classField' ? 'parameter' : drawn;
  // (After it, for the same reason.)
  const helper = pick(helpers);
  const helperBound = pick(helperBounds);
  const drawnSink = pick(helperSinks);
  const helperSink =
    read === 'nested' && drawnSink.name === 'key' ? helperSinks.find((sink) => sink.name === 'whole')! : drawnSink;
  // Every key of a row is a read of every field only where the row is typed with all of Todo's: one typed with some of
  // them (`Pick<>`, `Omit<>`, a structural type) holds the fields its type names, which the compiler selects, while the
  // run's data has every field. (A path into an object field of a row typed with some of them is refused: see
  // memberPathsHanded.tsx.)
  const helped = helper !== 'none' && (helperSink.name !== 'whole' || receiver.name === 'whole');

  const names = chain.map((_, index) => `Step${index + 1}`);
  const definitions: string[] = [];
  const viaHelper = (): { defs: string; element: string } => {
    const params = [helper === 'made' ? 'make: () => T' : 'row: T', helperSink.params].filter(Boolean).join(', ');
    const row = helper === 'made' ? 'make()' : 'row';
    const args = [helper === 'made' ? '() => todo' : 'todo', helperSink.args(reads[read])].filter(Boolean).join(', ');
    return {
      defs: `function viewOf<${helperBound}>(${params}) {\n  return ${helperSink.body(reads[read], row)};\n}`,
      element: `<span>{viewOf(${args})}</span>`,
    };
  };
  const last = helped ? viaHelper() : form.body(reads[read], 'todo');
  // A comparator compares a field of the author nothing else reads, where the row has one, so that the document must have
  // it too; otherwise the text.
  const comparesId =
    read === 'nested' && receiver.name !== 'structural' && chain.some((step) => step.name === 'memoCompared');
  const compare = comparesId
    ? 'before.todo.author?.id === after.todo.author?.id'
    : 'before.todo.text === after.todo.text';
  // The last component reads; it is given `{ todo, flag }` whatever hands it the data.
  const viewed =
    binding === 'ahead'
      ? `(() => {\n    const view = () => ${last.element};\n    const { todo, flag } = props;\n    return view();\n  })()`
      : last.element;
  definitions.push(
    chain.at(-1)!.define(names.at(-1)!, binding === 'ahead' ? 'props' : '{ todo, flag }', viewed, compare),
  );
  for (let index = chain.length - 2; index >= 0; index--) {
    const handing = handed[index]!;
    const element = handing.element(names[index + 1]!, callableIn(index))!;
    definitions.unshift(chain[index]!.define(names[index]!, handing.params, element, compare));
  }

  const inMap = source.name === 'mapped';
  const before = transform.before ?? '';
  const copy = transform.copy.replace(/\btodos\b/g, inMap ? '[todo]' : 'todos');
  const given = pathFlag ? `flag ? ${copy} : todo` : copy;
  const element = `<${names[0]} todo={${given}} flag={flag} />`;
  const body = inMap ? source.wrap(element, before) : `${before ? `${before}\n  ` : ''}${source.wrap(element, '')}`;
  const text =
    "import { startQuery, type Todo } from '../graphql';\n" +
    "import { Component, forwardRef, memo, type FC, type ReactNode } from 'react';\n" +
    `${helped ? (helperSink.name === 'path' ? `${lodash}\n` : '') : form.imports ? `${form.imports}\n` : ''}\n` +
    `type Row = ${receiver.type(read, transform.name === 'rest')};\ntype Props = { todo: Row; flag: boolean };\n` +
    `${last.defs ? `${last.defs}\n` : ''}\n${definitions.join('\n\n')}\n\n` +
    `export function Cell({ flag }: { flag: boolean }) {\n  ${source.setup}\n  ${body}\n}\n`;
  // A helper that lists every key of a row typed with all of Todo's fields reads fields no document can name: it must be refused.
  const listsEveryKey = helped && helperSink.name === 'whole';
  const flags = [pathFlag && 'path', !helped && form.flagged && 'read'].filter(Boolean).join('+') || 'none';
  return {
    seed,
    name: `generated_${seed}`,
    source: text,
    expect: listsEveryKey
      ? [/(?!)/]
      : comparesId
        ? [...reads[read].expect, /\bauthor\b[^}]*\bid\b/]
        : reads[read].expect,
    axes: {
      source: source.name,
      read,
      transform: transform.name,
      receiver: receiver.name,
      form: helped ? `helper:${helperSink.name}` : form.name,
      steps: chain.map((step) => step.name).join('>'),
      handings: handed.map((handing) => handing.name).join('>') || '-',
      flags,
      binding,
      helper: helped ? `${helper}<${helperBound}>` : 'none',
    },
  };
}

/** `1-400` or `7,12,30-32`: the seeds a run takes. */
export function seedsOf(setting: string): number[] {
  return setting.split(',').flatMap((part) => {
    const [from, to] = part.split('-').map(Number);
    return to === undefined ? [from!] : Array.from({ length: to - from! + 1 }, (_, index) => from! + index);
  });
}
