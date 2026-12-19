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
  { name: 'listItem', setup: 'const todos = startQuery().todos({ limit: 1 });\n  const todo = todos[0]!;', wrap: (element: string) => `return ${element};` },
  { name: 'underField', setup: 'const todos = startQuery().viewer!.todos;\n  const todo = todos[0]!;', wrap: (element: string) => `return ${element};` },
  {
    name: 'mapped',
    setup: 'const todos = startQuery().todos({ limit: 2 });',
    wrap: (element: string, before: string) => `return <>{todos.map((todo) => {\n    ${before}\n    return <span key={todo.id}>{${element}}</span>;\n  })}</>;`,
  },
];

/** What the last component reads of the data, and what the document must have for it. */
const reads = {
  scalar: { fields: ['text', 'done'], first: (row: string) => `${row}.text`, second: (row: string) => `String(${row}.done)`, named: ['text', 'String(done)'], expect: [/\btext\b/, /\bdone\b/] },
  nested: { fields: ['text', 'author'], first: (row: string) => `${row}.text`, second: (row: string) => `${row}.author?.name`, named: ['text', 'author?.name'], expect: [/\btext\b/, /\bauthor\b[^}]*\bname\b/] },
} as const;

/** The forms of the last component's reads; `flag` reads one or the other. */
const readForms: { name: string; flagged?: true; body: (read: (typeof reads)[keyof typeof reads], row: string) => { defs?: string; element: string } }[] = [
  { name: 'both', body: (read, row) => ({ element: `<span>{${read.first(row)}}{${read.second(row)}}</span>` }) },
  { name: 'flagged', flagged: true, body: (read, row) => ({ element: `<span>{flag ? ${read.first(row)} : ${read.second(row)}}</span>` }) },
  {
    name: 'destructured',
    body: (read, row) => ({ element: `(() => {\n    const { ${read.fields.join(', ')} } = ${row};\n    return <span>{${read.named[0]}}{${read.named[1]}}</span>;\n  })()` }),
  },
  { name: 'helper', body: (read, row) => ({ defs: `function label(row: Row) {\n  return [${read.first('row')}, ${read.second('row')}].join(' ');\n}`, element: `<span>{label(${row})}</span>` }) },
];

/**
 * How the place that receives the data types it. What a copy adds (`extra`, an `id` of its own) is in each; a copy
 * without `id` (`rest`) is received without it.
 */
const receivers: { name: string; type: (read: keyof typeof reads, withoutId: boolean) => string }[] = [
  { name: 'whole', type: (_read, withoutId) => (withoutId ? "Omit<Todo, 'id'> & { extra?: number }" : 'Todo & { extra?: number }') },
  { name: 'picked', type: (read) => `Pick<Todo, ${reads[read].fields.map((field) => `'${field}'`).join(' | ')}> & { extra?: number; id?: string }` },
  { name: 'omitted', type: (_read, withoutId) => `Omit<Todo, ${withoutId ? "'id' | " : ''}'note' | 'comments'> & { extra?: number }` },
  { name: 'structural', type: (read) => (read === 'scalar' ? '{ text: string; done: boolean; extra?: number; id?: string }' : '{ text: string; author?: { name: string } | null; extra?: number; id?: string }') },
];

/** How a component is written: `name`, its props `Props`, its body an element given `todo` and `flag` (or `props`). */
const steps: { name: string; callable: boolean; define: (name: string, params: string, body: string) => string }[] = [
  { name: 'function', callable: true, define: (name, params, body) => `function ${name}(${params}: Props) {\n  return ${body};\n}` },
  { name: 'fc', callable: true, define: (name, params, body) => `const ${name}: FC<Props> = (${params}) => ${body};` },
  { name: 'forwardRef', callable: false, define: (name, params, body) => `const ${name} = forwardRef<HTMLSpanElement, Props>((${params}, ref) => <span ref={ref}>{${body}}</span>);` },
  { name: 'callSignature', callable: true, define: (name, params, body) => `interface ${name}Type {\n  (props: Props): ReactNode | Promise<ReactNode>;\n}\nconst ${name}: ${name}Type = (${params}) => ${body};` },
  { name: 'memo', callable: false, define: (name, params, body) => `const ${name} = memo(function ${name}Inner(${params}: Props) {\n  return ${body};\n});` },
  { name: 'aliased', callable: false, define: (name, params, body) => `const ${name}Wrapped = memo((${params}: Props) => ${body});\nconst ${name} = ${name}Wrapped;` },
];

/** How a component hands the data to the next: as a prop, its props spread, or calling it. */
const handings: { name: string; params: string; element: (next: string, callable: boolean) => string | undefined }[] = [
  { name: 'prop', params: '{ todo, flag }', element: (next) => `<${next} todo={todo} flag={flag} />` },
  { name: 'spread', params: 'props', element: (next) => `<${next} {...props} />` },
  { name: 'called', params: '{ todo, flag }', element: (next, callable) => (callable ? `${next}({ todo, flag })` : undefined) },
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
  const callableIn = (index: number) => chain[index + 1]!.callable && chain[index]!.name !== 'forwardRef';
  const handed = chain.slice(0, -1).map((_, index) => {
    const callable = callableIn(index);
    const options = handings.filter((handing) => handing.element('Next', callable) !== undefined);
    return pick(options);
  });
  // The flag that chooses whether the copy or the data travels; the read form's own flag is the other.
  const pathFlag = transform.name !== 'none' && random() < 0.5;

  const names = chain.map((_, index) => `Step${index + 1}`);
  const definitions: string[] = [];
  const last = form.body(reads[read], 'todo');
  // The last component reads; it is given `{ todo, flag }` whatever hands it the data.
  definitions.push(chain.at(-1)!.define(names.at(-1)!, '{ todo, flag }', `${last.element}`));
  for (let index = chain.length - 2; index >= 0; index--) {
    const handing = handed[index]!;
    const element = handing.element(names[index + 1]!, callableIn(index))!;
    definitions.unshift(chain[index]!.define(names[index]!, handing.params, element));
  }

  const inMap = source.name === 'mapped';
  const before = transform.before ?? '';
  const copy = transform.copy.replace(/\btodos\b/g, inMap ? '[todo]' : 'todos');
  const given = pathFlag ? `flag ? ${copy} : todo` : copy;
  const element = `<${names[0]} todo={${given}} flag={flag} />`;
  const body = inMap ? source.wrap(element, before) : `${before ? `${before}\n  ` : ''}${source.wrap(element, '')}`;
  const text = "import { startQuery, type Todo } from '../graphql';\n" +
    "import { forwardRef, memo, type FC, type ReactNode } from 'react';\n\n" +
    `type Row = ${receiver.type(read, transform.name === 'rest')};\ntype Props = { todo: Row; flag: boolean };\n` +
    `${last.defs ? `${last.defs}\n` : ''}\n${definitions.join('\n\n')}\n\n` +
    `export function Cell({ flag }: { flag: boolean }) {\n  ${source.setup}\n  ${body}\n}\n`;
  const flags = [pathFlag && 'path', form.flagged && 'read'].filter(Boolean).join('+') || 'none';
  return {
    seed,
    name: `generated_${seed}`,
    source: text,
    expect: reads[read].expect,
    axes: {
      source: source.name,
      read,
      transform: transform.name,
      receiver: receiver.name,
      form: form.name,
      steps: chain.map((step) => step.name).join('>'),
      handings: handed.map((handing) => handing.name).join('>') || '-',
      flags,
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
