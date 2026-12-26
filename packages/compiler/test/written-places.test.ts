/**
 * Every form that writes a place counts as a write: a pattern (`[key] = [other]`), `for (key of keys)`, a cast on the left
 * side, and a write through another object that holds it or a namespace that has it. Each was seen by some of the analysis
 * and not by all of it, and what was written there was fetched without the fields read of it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { outcomesOf, type Program } from './small-programs.ts';

const BOTH = 'first{text} list{text}';
const AUTHOR_TOO = 'first{author{name} text}';

/** What a helper gives back once its parameter is written. */
const helper = (write: string): Program => ({
  before: `function same(read: Read): Read { ${write} return read; }`,
  body: 'return <p>{same(readText)(first)}{readAuthor(query.other)}</p>;',
  comes: 'TACTIQL1007',
});
/** A key a helper reads by, once it is written. */
const byKey = (write: string): Program => ({
  before: `function read<K extends keyof Todo>(todo: Todo, key: K, next: K, flip: boolean) { if (flip) { ${write} } return todo[key]; }`,
  body: "return <p>{String(read(first, 'text', 'done', flag))}</p>;",
  comes: 'first{done text}',
});
const ref = (write: string, comes = AUTHOR_TOO): Program => ({
  body: `const ref = useRef<Read>(readText); ${write} return <p>{ref.current(first)}</p>;`,
  comes,
});
const REGISTRY = 'const registry = { text: (todo: Todo) => todo.text as unknown };';
const AUTHOR = 'const author = (todo: Todo) => todo.author?.name as unknown;';
const registry = (write: string, comes = 'TACTIQL1055', made = REGISTRY): Program => ({
  before: `${made}\n${AUTHOR}\n${write}`,
  body: 'return <p>{String(registry.text(first))}{String(author(query.other))}</p>;',
  comes,
});
const READ_ONLY = 'first{text} other{author{name}}';
/** A registry of another module, which `writer` imports by `barrel` or as it is. */
const exported = (writer: string, barrel = '', comes = 'TACTIQL1055'): Program => ({
  modules: {
    'registry.ts': `import type { Todo } from './graphql';\nexport ${REGISTRY}`,
    'barrel.ts': barrel || 'export {};',
    'writer.ts': `import type { Todo } from './graphql';\nexport ${AUTHOR}\n${writer}`,
  },
  before: "import { registry } from './registry';\nimport { author } from './writer';",
  body: 'return <p>{String(registry.text(first))}{String(author(query.other))}</p>;',
  comes,
});

const PROGRAMS: Record<string, Program> = {
  'a default in a pattern in a pattern': {
    body: 'let author: User | null; [{ author } = first] = list; return <p>{author!.name}</p>;',
    comes: 'TACTIQL1001',
  },
  'a default of a property in an assignment': {
    body: 'let one: Todo; ({ a: { b: one } = { b: list[0]! } } = { a: flag ? { b: first } : undefined }); return <p>{one.text}</p>;',
    comes: 'TACTIQL1001',
  },
  'a cast target of a pattern': {
    body: 'let one: Todo = list[0]!; [one as Todo] = [first]; return <p>{one.text}</p>;',
    comes: BOTH,
  },

  'a parameter given back, in a pattern': helper('[read] = [readAuthor];'),
  'a parameter given back, in an object pattern': helper('({ next: read } = { next: readAuthor });'),
  'a parameter given back, by a loop': helper('for (read of [readAuthor]) {}'),
  'a parameter given back, through a cast': helper('(read as Read) = readAuthor;'),
  'a parameter given back, read in a pattern only': {
    ...helper('const [copy] = [read]; void copy;'),
    comes: 'first{text} other{author{name}}',
  },

  'a key swapped by a pattern': byKey('[key, next] = [next, key];'),
  'a key set by a loop': byKey('for (key of [next]) {}'),
  'a key set through a cast': byKey('(key as K) = next;'),
  'a key only copied': { ...byKey('const [copy] = [key]; void copy;'), comes: 'first{text}' },

  'a ref set by a pattern': ref('[ref.current] = [pick()];'),
  'a ref set by a loop': ref('for (ref.current of [pick()]) {}'),
  'a ref set through a cast': ref('(ref.current as Read) = pick();'),
  'a ref set in what a pattern does not write out': ref('[ref.current] = [pick()].slice();', 'TACTIQL1055'),
  'a ref only read by a pattern': ref('const [now] = [ref.current]; void now;', 'first{text}'),

  'a registry written by a pattern': registry('[registry.text] = [author];'),
  'a registry written by a loop': registry('for (registry.text of [author]) {}'),
  'a registry written through an object that holds it': registry(
    'const held = { registry }; held.registry.text = author;',
  ),
  'a registry written through what a function returns': registry('(() => registry)().text = author;'),
  'a registry written through a list, by a pattern': registry('const held = [registry]; [held[0]!.text] = [author];'),
  'a registry written through a Map': registry("new Map([['a', registry]]).get('a')!.text = author;"),
  'a registry written by its own method': registry(
    'registry.swap();',
    'TACTIQL1055',
    'const registry = { text: (todo: Todo) => todo.text as unknown, swap() { this.text = author; } };',
  ),
  'a registry of a record type, by a key': registry(
    'const held = { registry }; const at: string = "text"; held.registry[at] = author;',
    'TACTIQL1055',
    'const registry: Record<"text", (todo: Todo) => unknown> & Record<string, (todo: Todo) => unknown> = { text: (todo) => todo.text };',
  ),
  'a registry held, and only read there': registry('export const held = () => ({ registry });', READ_ONLY),
  'another object of its type written through one that holds it': registry(
    'const next = { text: author }; next.text = author; export const held = () => ({ registry });',
    READ_ONLY,
  ),

  'a registry written in a namespace a barrel names': exported(
    "import { ns } from './barrel';\nns.registry.text = author;",
    "export * as ns from './registry';",
  ),
  'a registry written in a namespace, by a string': exported(
    "import * as ns from './registry';\nns['registry'].text = author;",
  ),
  'a registry taken out of a namespace': exported(
    "import * as ns from './registry';\nconst { registry } = ns;\nregistry.text = author;",
  ),
  'a namespace handed on': exported(
    "import * as ns from './registry';\nconst set = (all: typeof ns) => { all.registry.text = author; };\nset(ns);",
  ),
  'a namespace a barrel exports as its default': exported(
    "import ns from './barrel';\nns.registry.text = author;",
    "import * as ns from './registry';\nexport default ns;",
  ),
  'a registry written in an object of another module': exported(
    "import { held } from './barrel';\nheld.registry.text = author;",
    "import { registry } from './registry';\nexport const held = { registry };",
  ),
  'a namespace only read': exported(
    "import { ns } from './barrel';\nvoid ns.registry.text;\nvoid ns['registry'].text;\nconst { registry } = ns;\nvoid registry.text;",
    "export * as ns from './registry';",
    READ_ONLY,
  ),
};

describe.each<BackendName>(['typescript', 'tsrs'])('every form that writes a place, on %s', (backend) => {
  let outcomes: Map<string, string>;
  beforeAll(async () => {
    outcomes = await outcomesOf(PROGRAMS, backend);
  }, compileLimit(6));
  it.each(Object.entries(PROGRAMS))('%s', (name, { comes }) => {
    expect(outcomes.get(name)).toBe(comes);
  });
});
