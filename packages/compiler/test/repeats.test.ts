/**
 * A document writes a field once: an inline fragment leaves out a field its selection set selects
 * the same way (`... on Bot { __typename id }` under a `Node` that selects `__typename id`). The
 * documents printed with each repeat (`TACTIQL_PRINT_REPEATS=1`, a switch for this test only) are
 * the oracle. Against it, every document asks the server for the same fields at every position,
 * for every object type the position can be, with every value of its `@include` and `@skip`
 * guards; every other field of every artifact (`open`, `nullable`, `reads`, parts, routes, the
 * refetch rule's) is the same, whatever reads it from the printed document; and `tactiql diff` says
 * a folded operation's persisted id changed with no field fetched differently.
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildSchema,
  getNamedType,
  isAbstractType,
  Kind,
  parse,
  print,
  visit,
  type DirectiveNode,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import {
  Compiler,
  diffSnapshots,
  formatDiff,
  loadConfig,
  parseSnapshot,
  renderSnapshot,
  resolveConfig,
  snapshotOf,
  type LinkedOperation,
  type ResolvedConfig,
  type Snapshot,
} from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { bigSchema } from './big-schema.ts';
import { runtimeStub } from './projectRuntime.ts';

const examples = join(import.meta.dirname, '..', '..', '..', 'examples');
const fixtures = join(import.meta.dirname, 'fixtures');

interface Compiled {
  /** Each artifact compiled code holds, written as it is, by name. */
  artifacts: Map<string, Record<string, unknown>>;
  schema: GraphQLSchema;
  snapshot: Snapshot;
  /** The codes of each module's diagnostics, by path. */
  codes: Map<string, string[]>;
}

/** A project compiled with each repeat printed (the oracle) or without. */
async function compiled(config: ResolvedConfig, repeats: boolean): Promise<Compiled> {
  const before = { repeats: process.env.TACTIQL_PRINT_REPEATS, threshold: process.env.TACTIQL_COMPACT_THRESHOLD };
  if (repeats) process.env.TACTIQL_PRINT_REPEATS = '1';
  else delete process.env.TACTIQL_PRINT_REPEATS;
  process.env.TACTIQL_COMPACT_THRESHOLD = '1e15';
  const compiler = await Compiler.create(config);
  try {
    const artifacts = new Map<string, Record<string, unknown>>();
    const codes = new Map<string, string[]>();
    const operations: LinkedOperation[] = [];
    for (const file of compiler
      .projectFiles()
      .filter((each) => /\.[cm]?tsx?$/.test(each) && !each.includes('/node_modules/'))) {
      const result = compiler.transform(file);
      if (!result) continue;
      codes.set(
        file,
        result.diagnostics.map((diagnostic) => diagnostic.code),
      );
      operations.push(...result.operations);
      for (const [name, text] of artifactsIn(result.code ?? ''))
        artifacts.set(name, JSON.parse(text) as Record<string, unknown>);
    }
    return {
      artifacts,
      codes,
      schema: compiler.schema.schema,
      snapshot: parseSnapshot(renderSnapshot(snapshotOf(compiler, operations))),
    };
  } finally {
    compiler.close();
    for (const [name, value] of [
      ['TACTIQL_PRINT_REPEATS', before.repeats],
      ['TACTIQL_COMPACT_THRESHOLD', before.threshold],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** The documents of an artifact, its own and those of its routes and parts' retries, by where they are. */
function documentsIn(value: unknown, at = ''): [string, string][] {
  if (!value || typeof value !== 'object') return [];
  const own = value as Record<string, unknown>;
  return [
    ...(typeof own.document === 'string'
      ? [[`${at}${typeof own.name === 'string' ? own.name : ''}`, own.document] as [string, string]]
      : []),
    ...Object.entries(own)
      .filter(([key]) => key !== 'document')
      .flatMap(([key, each]) => documentsIn(each, `${at}${key}.`)),
  ];
}

/** An artifact with its documents and their ids left out: what is read from the document, not the document. */
const unprinted = (artifact: unknown) =>
  JSON.stringify(artifact, (key, value: unknown) =>
    ['document', 'id', 'sent'].includes(key) && typeof value === 'string' ? '' : value,
  );

/**
 * A project's documents fetch what the oracle's do and write no field twice, and the rest of each
 * artifact is the oracle's. Returns the documents that changed, by where they are, and their bytes.
 */
async function compare(
  config: ResolvedConfig,
): Promise<{ changed: string[]; bytes: number; oracle: number; codes: Map<string, string[]> }> {
  const folded = await compiled(config, false);
  const oracle = await compiled(config, true);
  expect([...folded.artifacts.keys()].sort()).toEqual([...oracle.artifacts.keys()].sort());
  const changed: string[] = [];
  let bytes = 0;
  let oracleBytes = 0;
  for (const [name, artifact] of oracle.artifacts) {
    const written = folded.artifacts.get(name)!;
    expect(unprinted(written), name).toBe(unprinted(artifact));
    const documents = new Map(documentsIn(written));
    for (const [at, document] of documentsIn(artifact)) {
      const fold = documents.get(at)!;
      const names = [...new Set([...guards(parse(fold)), ...guards(parse(document))])].sort();
      expect(fetchedEachWay(folded.schema, parse(fold), names), at).toEqual(
        fetchedEachWay(oracle.schema, parse(document), names),
      );
      expect(writtenTwice(parse(fold)), at).toEqual([]);
      if (fold !== document) changed.push(at);
      bytes += fold.length;
      oracleBytes += document.length;
    }
  }
  // `tactiql diff`: an operation that folds is a new persisted id with every field fetched as it was.
  const diff = diffSnapshots(oracle.snapshot, folded.snapshot);
  for (const operation of diff.operations) {
    expect(operation, operation.name).toMatchObject({
      status: 'changed',
      changes: [],
      id: { before: expect.any(String), after: expect.any(String) },
    });
  }
  if (diff.operations.length) {
    expect(formatDiff(diff, { ref: 'main', commit: 'c', mergeBase: true })).toContain(
      '(the same fields; the document changed',
    );
  }
  return { changed: changed.sort(), bytes, oracle: oracleBytes, codes: folded.codes };
}

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** A project in a directory of its own: a schema, its files, and a tsconfig that keeps JSX as it is. */
function project(sdl: string, files: Record<string, string>): ResolvedConfig {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-repeats-')));
  roots.push(root);
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  writeFileSync(join(root, 'schema.graphql'), sdl);
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2023',
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'preserve',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
      include: ['src'],
    }),
  );
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', name), text);
  return resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' });
}

describe('a document writes each field once and asks for what it did', () => {
  it(
    'on a schema of GitHub’s size',
    async () => {
      const schema = bigSchema();
      const { changed, bytes, oracle } = await compare(
        project(schema.sdl, {
          'shapes.ts': `import { startMutation, startQuery } from './graphql';
export function nodeTitle(id: string) {
  const node = startQuery().node({ id });
  return node?.__typename === 'Issue' ? node.title : node?.id;
}
export function timeline(number: number) {
  return startQuery().issue({ number })?.timelineItems({ first: 20 }).nodes?.map((item) => item?.__typename);
}
export function timelineActors(number: number) {
  return startQuery().issue({ number })?.timelineItems({ first: 20 }).nodes?.map((item) => item?.actor?.login);
}
export function act() {
  const mutation = startMutation();
  return async (subjectId: string) => (await mutation.${schema.mutation}({ input: { subjectId, body: 'b' } }))?.subject?.id;
}
`,
        }),
      );
      // The `Node` position read by `__typename` wrote `__typename id` again for each of its 300 types.
      expect(changed).toEqual(['shapes_nodeTitleQuery']);
      expect(oracle - bytes).toBeGreaterThan(15000);
    },
    compileLimit(8),
  );

  it(
    'in a list of an interface, in a deferred fragment, and in a fragment under a guard',
    async () => {
      const config = project(
        `directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
type Query { item(id: ID!): Item, items: [Item], todo(id: ID!): Todo }
interface Item { id: ID! title: String }
type Todo implements Item { id: ID! title: String done: Boolean! comments(first: Int!): [Comment!]! }
type Note implements Item { id: ID! title: String body: String }
type Link implements Item { id: ID! title: String url: String }
type Comment { id: ID! body: String! }
`,
        {
          'fold.tsx': `import { Later, startQuery, type Item } from './graphql';

// A list of an interface read by __typename: the other members read only the key the list selects.
export function Items() {
  return startQuery().items?.map((item) => (item?.__typename === 'Todo' ? item.done : item?.id));
}

function Detail({ item }: { item: Item }) {
  return <b>{item.__typename === 'Note' ? item.body : item.id}</b>;
}

// A part on an interface: the members' fragments inside the deferred fragment repeat its key.
export function Deferred({ id }: { id: string }) {
  const item = startQuery().item({ id });
  return item && <p>{item.title}<Later pending="…"><Detail item={item} /></Later></p>;
}

// Guarded by a prop: the fragment is spread under @include, and its members' fragments fold inside it.
export function Guarded({ id, open }: { id: string; open: boolean }) {
  const item = startQuery().item({ id });
  return item && <p>{item.title}{open && <Detail item={item} />}</p>;
}
`,
          'keyOnly.tsx': `import { Later, startQuery, type Todo } from './graphql';

function Key({ todo }: { todo: Todo }) {
  return <i>{todo.id}</i>;
}

// A part that reads only its parent's key defers nothing, and says so.
export function KeyOnly({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <Later pending="…"><Key todo={todo} /></Later>;
}
`,
        },
      );
      const { changed, codes } = await compare(config);
      expect(changed).toEqual(CHANGED.fold);
      // A part that reads only its parent's key is never a deferred fragment the fold could leave empty: the compiler refuses it.
      expect(codes.get(join(config.root, 'src', 'keyOnly.tsx'))).toEqual(['TACTIQL1345']);
    },
    compileLimit(4),
  );

  it.each(['later', 'guards'])(
    'in the %s fixture',
    async (name) => {
      const { changed } = await compare(
        resolveConfig({ root: join(fixtures, name), schema: 'schema.graphql', backend: 'typescript' }),
      );
      expect(changed).toEqual(CHANGED[name] ?? []);
    },
    compileLimit(8),
  );

  // Only an inline fragment can repeat a field of its selection set: an example whose committed snapshot (held to what
  // the compiler writes by snapshot.test.ts) has none prints the same documents either way.
  const inline = readdirSync(examples).filter(
    (name) =>
      readdirSync(join(examples, name)).includes('tactiql.config.ts') &&
      readFileSync(join(examples, name, 'tactiql.operations.graphql'), 'utf8').includes('... on '),
  );
  it('compares the examples that have an inline fragment', () => {
    expect(inline).toEqual(expect.arrayContaining(['next', 'todos']));
  });

  it.each(inline)(
    'in the %s example',
    async (name) => {
      const { changed } = await compare({ ...(await loadConfig(join(examples, name))), backend: 'typescript' });
      // The operations whose persisted id this changed.
      expect(changed).toEqual(CHANGED[name] ?? []);
    },
    compileLimit(12),
  );
});

/** The documents each project writes shorter, by where they are in their artifacts; none elsewhere. */
const CHANGED: Record<string, string[]> = {
  fold: ['fold_DeferredQuery', 'fold_GuardedQuery', 'fold_ItemsQuery'],
  todos: ['TodoDetails_AuthorTodos_feedPagesQuery'],
};

describe('the comparison', () => {
  const schema = buildSchema(`type Query { item(id: ID!): Item }
interface Item { id: ID! }
type Todo implements Item { id: ID! title: String }
type Note implements Item { id: ID! }
`);
  const each = (text: string) => {
    const document = parse(text);
    return fetchedEachWay(schema, document, guards(document));
  };

  it('sees a field a document no longer asks for on one type', () => {
    expect(each('query Q { item(id: "1") { __typename id ... on Todo { __typename } } }')).not.toEqual(
      each('query Q { item(id: "1") { __typename id ... on Todo { title } } }'),
    );
  });

  it('sees a field folded into a parent that has another guard', () => {
    const oracle = parse(
      'query Q($a: Boolean!) { item(id: "1") { __typename id @include(if: $a) ... on Todo { id } } }',
    );
    const folded = parse('query Q($a: Boolean!) { item(id: "1") { __typename id @include(if: $a) } }');
    expect(fetchedEachWay(schema, folded, ['a'])).not.toEqual(fetchedEachWay(schema, oracle, ['a']));
  });

  it('sees a field written twice', () => {
    expect(writtenTwice(parse('query Q { item(id: "1") { __typename id ... on Todo { id title } } }'))).toEqual([
      'Todo.id',
    ]);
  });
});

describe('tactiql diff', () => {
  const base = { ref: 'main', commit: 'c', mergeBase: true };
  const snapshot = (id: string, outer: string, inner: string) =>
    parseSnapshot(
      `# Q · query · src/a.ts › A · id ${id}\nquery Q($id: ID!, $a: Boolean!) {\n  node(id: $id) {\n    ${outer}  # key\n    ... on User {\n${inner}      name\n    }\n  }\n}\n`,
    );

  it('says a field an inline fragment wrote again, and writes no more, is the same fields asked with a new persisted id', () => {
    const text = formatDiff(
      diffSnapshots(snapshot('111111111111', 'id', '      id  # key\n'), snapshot('222222222222', 'id', '')),
      base,
    );
    expect(text).toContain(
      'Q   src/a.ts › A\n  persisted id  111111111111 → 222222222222 (the same fields; the document changed',
    );
    expect(text).not.toContain('- id');
  });

  it('says a field is removed when the set has it under another condition', () => {
    const diff = diffSnapshots(
      snapshot('111111111111', 'id @include(if: $a)', '      id  # key\n'),
      snapshot('222222222222', 'id @include(if: $a)', ''),
    );
    expect(diff.operations[0]!.changes).toEqual([
      { kind: 'removed-field', field: 'id', path: 'node(id: $id) › ... on User' },
    ]);
  });
});

/** The variables a document's `@include` and `@skip` read. */
function guards(document: DocumentNode): string[] {
  const names = new Set<string>();
  visit(document, {
    Directive(directive) {
      if (directive.name.value !== 'include' && directive.name.value !== 'skip') return;
      for (const arg of directive.arguments ?? [])
        if (arg.value.kind === Kind.VARIABLE) names.add(arg.value.name.value);
    },
  });
  return [...names].sort();
}

/** Every combination of the guards' values, up to ten of them; past that all off, all on, and each alone on and alone off. */
function states(names: readonly string[]): Record<string, boolean>[] {
  const of = (on: (at: number) => boolean) => Object.fromEntries(names.map((name, at) => [name, on(at)]));
  if (names.length <= 10)
    return Array.from({ length: 2 ** names.length }, (_, bits) => of((at) => (bits & (1 << at)) !== 0));
  return [
    of(() => false),
    of(() => true),
    ...names.flatMap((_, one) => [of((at) => at === one), of((at) => at !== one)]),
  ];
}

/** What a document asks the server for with each combination of values of these guards. */
function fetchedEachWay(schema: GraphQLSchema, document: DocumentNode, names: readonly string[]): string[] {
  return states(names).map((values) => fetched(schema, document, values));
}

/**
 * What a document asks the server for with these values of its guards: per operation, at each
 * position, for each object type the position can be, each response key with the fields written
 * under it (name, arguments, directives other than `@include` and `@skip`, and those of the
 * fragments it is in, `@defer` with its label) and what is fetched below. One JSON text.
 */
function fetched(schema: GraphQLSchema, document: DocumentNode, values: Readonly<Record<string, boolean>>): string {
  const fragments = new Map(
    document.definitions
      .filter((each): each is FragmentDefinitionNode => each.kind === Kind.FRAGMENT_DEFINITION)
      .map((each) => [each.name.value, each]),
  );
  const types = (name: string) => {
    const type = schema.getType(name)!;
    return isAbstractType(type) ? schema.getPossibleTypes(type).map((each) => each.name) : [name];
  };
  const on = (directives: readonly DirectiveNode[] | undefined) =>
    (directives ?? []).every((directive) => {
      const name = directive.name.value;
      if (name !== 'include' && name !== 'skip') return true;
      const arg = directive.arguments?.find((each) => each.name.value === 'if')?.value;
      const value =
        arg?.kind === Kind.VARIABLE ? (values[arg.name.value] ?? false) : arg?.kind === Kind.BOOLEAN && arg.value;
      return name === 'include' ? value : !value;
    });
  const others = (directives: readonly DirectiveNode[] | undefined) =>
    (directives ?? [])
      .filter((directive) => directive.name.value !== 'include' && directive.name.value !== 'skip')
      .map(print);
  type At = { written: Set<string>; below: SelectionNode[]; type?: string };
  const collect = (object: string, selections: readonly SelectionNode[], via: string, out: Map<string, At>) => {
    for (const selection of selections) {
      if (!on(selection.directives)) continue;
      const directives = [via, ...others(selection.directives)].filter(Boolean).join(' ');
      if (selection.kind === Kind.FIELD) {
        const key = (selection.alias ?? selection.name).value;
        let at = out.get(key);
        if (!at) out.set(key, (at = { written: new Set(), below: [] }));
        at.written.add(
          `${selection.name.value}(${(selection.arguments ?? []).map(print).join(', ')})${directives ? ` ${directives}` : ''}`,
        );
        if (selection.selectionSet) {
          at.below.push(...selection.selectionSet.selections);
          const owner = schema.getType(object) as unknown as {
            getFields(): Record<string, { type: Parameters<typeof getNamedType>[0] }>;
          };
          at.type = getNamedType(owner.getFields()[selection.name.value]!.type)!.name;
        }
        continue;
      }
      const fragment = selection.kind === Kind.INLINE_FRAGMENT ? selection : fragments.get(selection.name.value)!;
      const condition = fragment.typeCondition?.name.value;
      if (!condition || types(condition).includes(object))
        collect(object, fragment.selectionSet.selections, directives, out);
    }
  };
  const walk = (type: string, selections: readonly SelectionNode[]): unknown =>
    Object.fromEntries(
      types(type)
        .sort()
        .map((object) => {
          const out = new Map<string, At>();
          collect(object, selections, '', out);
          return [
            object,
            Object.fromEntries(
              [...out]
                .sort(([a], [b]) => (a < b ? -1 : 1))
                .map(([key, at]) => [
                  key,
                  { written: [...at.written].sort(), ...(at.type ? { below: walk(at.type, at.below) } : {}) },
                ]),
            ),
          ];
        }),
    );
  const roots = {
    query: schema.getQueryType(),
    mutation: schema.getMutationType(),
    subscription: schema.getSubscriptionType(),
  };
  return JSON.stringify(
    document.definitions.flatMap((each) =>
      each.kind === Kind.OPERATION_DEFINITION
        ? [[each.name?.value, walk(roots[each.operation]!.name, each.selectionSet.selections)]]
        : [],
    ),
  );
}

/** The fields without a selection an inline fragment writes that its selection set selects the same way, `__typename` aside. */
function writtenTwice(document: DocumentNode): string[] {
  const twice: string[] = [];
  const visitSet = (set: SelectionSetNode) => {
    const own = new Set(
      set.selections.flatMap((each) => (each.kind === Kind.FIELD && !each.selectionSet ? [print(each)] : [])),
    );
    for (const selection of set.selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT && !selection.directives?.length) {
        for (const inner of selection.selectionSet.selections) {
          if (
            inner.kind === Kind.FIELD &&
            !inner.selectionSet &&
            inner.name.value !== '__typename' &&
            own.has(print(inner))
          ) {
            twice.push(`${selection.typeCondition?.name.value}.${print(inner)}`);
          }
        }
      }
      if ('selectionSet' in selection && selection.selectionSet) visitSet(selection.selectionSet);
    }
  };
  for (const each of document.definitions) if ('selectionSet' in each && each.selectionSet) visitSet(each.selectionSet);
  return twice;
}

/** Each artifact compiled code holds, by operation name, as its JSON text. */
function artifactsIn(code: string): [string, string][] {
  return [...code.matchAll(/const \$tactiql_(\w+) = \{/g)].map((match) => {
    let depth = 0;
    let quoted = false;
    let end = match.index + match[0].length - 1;
    for (; end < code.length; end++) {
      const char = code[end];
      if (quoted) {
        if (char === '\\') end++;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{' || char === '[') depth++;
      else if ((char === '}' || char === ']') && --depth === 0) break;
    }
    return [match[1]!, code.slice(match.index + match[0].length - 1, end + 1)];
  });
}
