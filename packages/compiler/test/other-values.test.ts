/**
 * A value that is one of two, or in a place the code names in another way, is followed to both: a default in a pattern, a
 * spread that may write a property, an item a list method gives back, an argument after a spread, a list filled under
 * another name. Each lost one of the two, and nothing was said.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { outcomesOf, type Program } from './small-programs.ts';

const BOTH = 'first{text} list{text}';
const body = (code: string, comes = BOTH, before = ''): Program => ({ body: code, comes, before });
const MAYBE = 'const maybe = flag ? first : undefined;';
/** `first` put into `rows`, a copy of `list`. */
const filled = (code: string, comes = BOTH, before = ''): Program =>
  body(`const rows = [...list]; ${code} return <p>{rows.map((row) => row.text)}</p>;`, comes, before);
const boxes = (code: string, comes = BOTH): Program =>
  body(
    `const rows = [...list]; ${code} return <p>{a.first().text}</p>;`,
    comes,
    "import { createBox, type Boxed } from 'box';",
  );
const spread = (object: string, comes = BOTH): Program =>
  body(`const it = ${object}; return <p>{it.todo.text}</p>;`, comes);
/** An item of a list typed object, given back by a method. */
const loose = (item: string): Program =>
  body(
    `const bag: object[] = []; bag.push(...list); return <p>{(${item} as { text: string }).text}</p>;`,
    'TACTIQL1001',
  );
const middle = (call: string, comes = 'list{text}'): Program =>
  body(
    `const pair = [list[0]!, list[1]!] as const; return <p>{${call}.text}</p>;`,
    comes,
    'const mid = (a: Todo, b: Todo, c: Todo) => b;\nconst last = (a: Todo, b: Todo, c: Todo) => c;',
  );
const reads = (list: string, comes = 'first{author{name} text}'): Program =>
  body(`return <p>{${list}.map((read) => read(first)).join()}</p>;`, comes);
const reducer = (declared: string, comes: string): Program =>
  body(
    'const [state, dispatch] = useReducer(reducer, { picked: null } as State); return <p onClick={() => dispatch({ todo: first })}>{state.picked?.text}</p>;',
    comes,
    `type State = { picked: Todo | null; label?: string };\n${declared}`,
  );
const REDUCE = '(state: State, action: { todo: Todo }): State => ({ picked: action.todo, label: action.todo.text })';

const PROGRAMS: Record<string, Program> = {
  'a default of a pattern': body(`${MAYBE} const { todo = list[0]! } = { todo: maybe }; return <p>{todo.text}</p>;`),
  'a default of props taken apart in the body': body(
    'return <Row todo={flag ? first : undefined} other={list[0]!} />;',
    BOTH,
    'function Row(props: { todo?: Todo; other: Todo }) { const { todo = props.other } = props; return <p>{todo.text}</p>; }',
  ),
  'a default of a list pattern': body('const [one = first] = list; return <p>{one.text}</p>;'),
  'a default of a pattern in a pattern': body('const [{ text } = first] = list; return <p>{text}</p>;'),
  'a default that is an empty list': body(
    'const { rows = [] } = { rows: flag ? list : undefined }; return <p>{rows.map((row) => row.text)}</p>;',
    'list{text}',
  ),
  'a function that is a default': body(
    'const { read = readAuthor } = { read: flag ? readText : undefined }; return <p>{read(first)}</p>;',
    'first{author{name} text}',
  ),
  'a function that is the default of a prop': body(
    'return <Row todo={first} />;',
    'first{author{name}}',
    'function Row({ todo, read = readAuthor }: { todo: Todo; read?: Read }) { return <p>{read(todo)}</p>; }',
  ),
  'a function that is the default of a prop taken apart in the body': body(
    'return <Row todo={first} />;',
    'first{author{name}}',
    'function Row(props: { todo: Todo; read?: Read }) { const { todo, read = readAuthor } = props; return <p>{read(todo)}</p>; }',
  ),

  'a push through a cast': filled('(rows as Todo[]).push(first);'),
  'a push through `!`': filled('rows!.push(first);'),
  'a push called with `?.(`': filled('rows.push?.(first);'),
  'a push after a comment': filled('rows /* all of them */.push(first);'),
  'a push into one or the other': filled('(rows ?? []).push(first);'),
  'a push through a let': filled('let out = rows; out.push(first);'),
  'a push through `??`': filled('const out = rows ?? []; out.push(first);'),
  'a push through a name assigned later': filled('let out: Todo[] = []; if (flag) out = rows; out.push(first);'),
  'a push through an object that holds it': filled('const held = { rows }; held.rows.push(first);'),
  'a push through a Map it is set in': filled(
    "const by = new Map<string, Todo[]>(); by.set('a', rows); by.get('a')!.push(first);",
  ),
  'a push through a ref': filled('const ref = useRef(rows); ref.current.push(first);'),
  'a push into what a function gives back': filled(
    'same(rows).push(first);',
    BOTH,
    'function same(rows: Todo[]) { return rows; }',
  ),
  'a let that takes nothing in': filled('let out = rows; if (flag) out = [];', 'list{text}'),
  'a Map it is set in, given another list': filled(
    "const by = new Map<string, Todo[]>(); by.set('a', rows); by.set('b', [first]);",
    'list{text}',
  ),
  'two lists, one of them picked by a let': body(
    'const open: Todo[] = [], done: Todo[] = []; for (const todo of list) { let into = open; if (todo.done) into = done; into.push(todo); } return <p>{[...open, ...done].map((todo) => todo.text)}</p>;',
    'list{done text}',
  ),
  'a push through an angle cast': {
    body: 'const rows = [...list]; (<Todo[]>rows).push(first); return rows.map((row) => row.text).join();',
    comes: BOTH,
    ts: true,
  },
  'a second box of a list given with satisfies': boxes(
    'const a = createBox(rows); const b = createBox(rows satisfies Todo[]); b.add(first);',
  ),
  'a second box of a list under another name': boxes(
    'const same = rows; const a = createBox(rows); const b = createBox(same); b.add(first);',
  ),
  'a second box that is written with satisfies': boxes(
    'const a = createBox(rows); const b = createBox(rows) satisfies Boxed<Todo>; b.add(first);',
  ),

  'a list a flatMap callback writes out with a spread': body(
    'const more = list.map((todo) => ({ todo })); const rows = [first].flatMap((todo) => [{ todo }, ...more]); return <p>{rows.map((row) => row.todo.text)}</p>;',
  ),

  'a spread of one of two objects': spread('{ todo: first, ...(flag ? { todo: list[0]! } : {}) }'),
  'a spread behind `&&`': spread('{ todo: first, ...(flag && { todo: list[0]! }) }'),
  'two such spreads': spread('{ ...{ todo: first }, ...(flag ? { todo: list[0]! } : {}) }'),
  'a spread that always writes it': spread('{ todo: first, ...{ todo: list[0]! } }', 'list{text}'),
  'a spread in the attributes of an element': body(
    'return <Row todo={first} {...(flag ? { todo: list[0]! } : {})} />;',
    BOTH,
    'function Row({ todo }: { todo: Todo }) { return <p>{todo.text}</p>; }',
  ),
  'data spread after a field of its own': body(
    'const it = { author: list[0]!.author, ...first }; return <p>{it.author?.name}</p>;',
    'first{author{name}}',
  ),

  'an item splice gives back': loose('bag.splice(0, 1)[0]'),
  'an item of a reversed list': loose('bag.reverse()[0]'),
  'an item of a flat list': loose('bag.flat()[0]'),
  'an item reduce gives back': loose('bag.reduce((one, next) => next)'),

  'an argument after a spread of two': middle('last(...pair, first)', 'first{text}'),
  'an argument in a spread of two': middle('mid(...pair, first)'),
  'an argument in a spread after one': middle('mid(first, ...pair)'),
  'an argument in a list written there': middle('mid(...[list[0]!, list[1]!], first)'),

  'a function toSpliced puts in': reads('[readText].toSpliced(0, 0, pick())'),
  'functions toSpliced puts in from a list': reads('[readText].toSpliced(0, 0, ...[pick()])'),
  'toSpliced that only takes out': reads('[readText, readText].toSpliced(0, 1)', 'first{text}'),

  'a reducer in a const, called elsewhere': reducer(
    `const reducer = ${REDUCE};\nexport const label = (todo: Todo) => reducer({ picked: null }, { todo }).label;`,
    'TACTIQL1001 TACTIQL1020',
  ),
  'a reducer in a const, exported': reducer(`export const reducer = ${REDUCE};`, 'TACTIQL1001'),
  'a reducer in a const of its own': reducer(`const reducer = ${REDUCE};`, 'first{text}'),
};

describe.each<BackendName>(['typescript', 'tsrs'])('either of two values, on %s', (backend) => {
  let outcomes: Map<string, string>;
  beforeAll(async () => {
    outcomes = await outcomesOf(PROGRAMS, backend);
  }, compileLimit(6));
  it.each(Object.entries(PROGRAMS))('%s', (name, { comes }) => {
    expect(outcomes.get(name)).toBe(comes);
  });
});
