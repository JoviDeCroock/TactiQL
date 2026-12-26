/**
 * Two spreads on one object with different arguments (see `KeyPlan` in link.ts): the later
 * site's fields are aliased under keys of its own, the compiler passes it those keys in the
 * hidden prop `$tactiql`, and its component reads them there. Each shape is compiled on both
 * backends, in both `fragmentArguments` modes, and rendered against a GraphQL server built
 * from the fixture schema, with the development guard and the argument check on: every
 * size asked for is the size shown.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, executeSync, parse } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guardData, verifyArguments } from '../../runtime/src/guard.ts';
import { mock } from '../../runtime/src/testing.ts';
import {
  Compiler,
  fieldModules,
  operationFields,
  readIndex,
  resolveConfig,
  why,
  type BackendName,
  type Diagnostic,
} from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
const schema = buildSchema(readFileSync(join(fixture, 'schema.graphql'), 'utf8'));

/** The server's data: a user's avatar is `avatar-<size>`, a todo's comments as many as asked for. */
function rootValue() {
  const user = (n: number) => ({
    id: `u${n}`,
    name: `user ${n}`,
    avatar: ({ size }: { size: number }) => `avatar-${size}`,
    todos: () => [todo(`${n}1`), todo(`${n}2`)],
    todoPages: ({ first }: { first: number }) => ({
      edges: Array.from({ length: first }, (_, index) => ({ cursor: `${index}`, node: todo(`${n}${index}`) })),
      pageInfo: { hasNextPage: false, endCursor: null },
    }),
  });
  const todo = (id: string) => ({
    id,
    text: `todo ${id}`,
    done: false,
    author: user(Number(id[0]) || 0),
    tags: [],
    comments: ({ first }: { first?: number | null }) =>
      Array.from({ length: first ?? 2 }, (_, index) => ({
        id: `c${index}`,
        body: `comment ${index}`,
        author: user(index + 1),
      })),
  });
  return { todo: ({ id }: { id: string }) => todo(id), viewer: () => user(0), todos: () => ['1', '2'].map(todo) };
}

const components = `import { startQuery, type User, type Todo } from './graphql';
declare function memo<T>(component: T): T;

export function Chip({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size }) ?? ''} width={size} />;
}
export function Card({ user, size }: { user: User; size: number }) {
  return <figure><img src={user.avatar({ size }) ?? ''} />{user.name}</figure>;
}
/** The same child twice with two sizes, and an unrelated one: three sites, two equal. */
export function Unrelated() {
  const viewer = startQuery().viewer;
  return viewer && <><Chip user={viewer} size={24} /><Card user={viewer} size={96} /><Chip user={viewer} size={24} /></>;
}
export function Twice() {
  const viewer = startQuery().viewer;
  return viewer && <><Chip user={viewer} size={32} /><Chip user={viewer} size={128} /><Chip user={viewer} size={64} /></>;
}
/** Passed straight on, two levels down, with the props destructured around a rest element. */
function Line({ todo, size, ...rest }: { todo: Todo; size: number; title?: string }) {
  return <li title={rest.title}>{todo.text}{todo.author && <Row user={todo.author} size={size} />}</li>;
}
function Row(props: { user: User; size: number }) {
  return <span>{props.user.name}<Chip user={props.user} size={props.size} /></span>;
}
export function Deep() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <ul><Line todo={todo} size={16} /><Line todo={todo} size={64} title="big" /></ul>;
}
/** In a list, each item rendered by two components with two sizes. */
export function Listed() {
  const todos = startQuery().todos();
  return <ul>{todos.map((todo) => todo.author && <li key={todo.id}><Chip user={todo.author} size={24} /><Card user={todo.author} size={96} /></li>)}</ul>;
}
/** A nested object, and a list with a selection of its own under the aliased key. */
function Byline({ todo, size }: { todo: Todo; size: number }) {
  return <p>{todo.author?.avatar({ size })}</p>;
}
function Thread({ todo, count }: { todo: Todo; count: number }) {
  return <ol>{todo.comments({ first: count }).map((comment) => <li key={comment.id}>{comment.body}:{comment.author.avatar({ size: count })}</li>)}</ol>;
}
export function Nested() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <><Byline todo={todo} size={8} /><Byline todo={todo} size={80} /><Thread todo={todo} count={1} /><Thread todo={todo} count={3} /></>;
}
/** Rendered through memo(), which hands the props on as they are. */
const Memo = memo(Card);
export function Memoized() {
  const viewer = startQuery().viewer;
  return viewer && <><Chip user={viewer} size={24} /><Memo user={viewer} size={96} /></>;
}
/** Props taken apart in the body: the props it names, so the keys have their place on the object. */
function Body(props: { user: User; size: number }) {
  const { user, size } = props;
  return <img src={user.avatar({ size }) ?? ''} />;
}
export function Destructured() {
  const viewer = startQuery().viewer;
  return viewer && <><Body user={viewer} size={7} /><Body user={viewer} size={70} /></>;
}
/** A guard on either site, and values the query computes. */
export function Guarded({ big, n }: { big: boolean; n: number }) {
  const viewer = startQuery().viewer;
  return viewer && <>{!big && <Chip user={viewer} size={n} />}{big && <Card user={viewer} size={n * 4} />}<Chip user={viewer} size={n + 1} /></>;
}
`;

/** Shapes that keep TACTIQL2005: the keys could not be shown to reach the reader, or the key is taken as the compiler writes it. */
const refused = `import { startMutation, startPages, startQuery, temporaryId, type User } from './graphql';

export function Chip({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size }) ?? ''} />;
}
export function Called() {
  const viewer = startQuery().viewer;
  return viewer && <><Chip user={viewer} size={24} />{Chip({ user: viewer, size: 96 })}</>;
}
function Whole(props: { user: User; size: number }) {
  return <img src={props.user.avatar({ size: props.size }) ?? ''} title={Object.keys(props).join()} />;
}
export function WholeProps() {
  const viewer = startQuery().viewer;
  return viewer && <><Chip user={viewer} size={24} /><Whole user={viewer} size={96} /></>;
}
function Rest(props: { user: User; size: number; title?: string }) {
  const { user, size, ...rest } = props;
  return <img src={user.avatar({ size }) ?? ''} {...rest} />;
}
export function RestInBody() {
  const viewer = startQuery().viewer;
  return viewer && <><Chip user={viewer} size={24} /><Rest user={viewer} size={96} /></>;
}
function avatarOf(user: User, size: number) {
  return user.avatar({ size });
}
function Helper({ user, size }: { user: User; size: number }) {
  return <img src={avatarOf(user, size) ?? ''} />;
}
export function Outside() {
  const viewer = startQuery().viewer;
  return viewer && <><Chip user={viewer} size={24} /><Helper user={viewer} size={96} /></>;
}
function Tasks({ user, limit }: { user: User; limit: number }) {
  const mutation = startMutation();
  const add = () => mutation.addTodo({ text: 'a' }, { insert: { into: user.tasks({ limit }), value: { id: temporaryId(), text: 'a' } } });
  return <ul onClick={add}>{user.tasks({ limit }).map((task) => <li key={task.id}>{task.text}</li>)}</ul>;
}
export function Inserted() {
  const viewer = startQuery().viewer;
  return viewer && <><Tasks user={viewer} limit={1} /><Tasks user={viewer} limit={2} /></>;
}
function Feed({ user, size }: { user: User; size: number }) {
  const feed = startPages(user, (user, after = null) => user.todoPages({ first: size, after }), (page) => page.pageInfo.endCursor);
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}</ul>;
}
export function Paged() {
  const viewer = startQuery().viewer;
  return viewer && <><Feed user={viewer} size={1} /><Feed user={viewer} size={2} /></>;
}
function Inner({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size }) ?? ''} />;
}
function Outer(props: { user: User; size: number }) {
  return <Inner {...props} />;
}
export function Spread() {
  const viewer = startQuery().viewer;
  return viewer && <><Chip user={viewer} size={24} /><Outer user={viewer} size={96} /></>;
}
`;

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'tactiql-keys-'));
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  // A list with arguments on an object, for insert.into.
  writeFileSync(
    join(root, 'schema.graphql'),
    `${readFileSync(join(fixture, 'schema.graphql'), 'utf8')}\nextend type User {\n  tasks(limit: Int!): [Todo!]!\n}\n`,
  );
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', name), text);
  return root;
}

interface Artifact {
  name: string;
  document: string;
}

type Element = { type: string; props: Record<string, unknown>; children: unknown[] };
const Fragment = Symbol('Fragment');
/** JSX that renders at once: a component is called with its props, an element kept as it is. */
function h(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): unknown {
  if (type === Fragment) return children;
  if (typeof type === 'function') return type({ ...props, children });
  return { type: type as string, props: props ?? {}, children } satisfies Element;
}
/** The images and text shown, in order. */
function shown(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(shown);
  if (node === null || node === undefined || node === false || node === true) return [];
  if (typeof node !== 'object') return [String(node)];
  const element = node as Element;
  return [...(element.type === 'img' ? [`img:${element.props.src}`] : []), ...element.children.flatMap(shown)];
}

const failures = (diagnostics: readonly Diagnostic[]) =>
  diagnostics.filter((diagnostic) => diagnostic.severity === 'error');

let loaded = 0;
/**
 * Compiled code as a module (JSX turned into calls of `h` by the test runner's transform):
 * the graphql module and React are stand-ins, and the query runs against the server.
 */
async function load(code: string, documents: (artifact: Artifact) => string = (artifact) => artifact.document) {
  const verifyName = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(code)?.[1] ?? '$tactiqlVerify';
  const startQuery = (artifact: Artifact, variables?: Record<string, unknown>) => {
    const variableValues = JSON.parse(JSON.stringify(variables ?? {}));
    const result = executeSync({
      schema,
      document: parse(documents(artifact), { experimentalFragmentArguments: true }),
      rootValue: rootValue(),
      variableValues,
    });
    expect(result.errors).toBeUndefined();
    return guardData(JSON.parse(JSON.stringify(result.data)), artifact as never, variables);
  };
  const memo = <T>(component: T) => component;
  const id = `keys${loaded++}`;
  (globalThis as Record<string, unknown>)[id] = { startQuery, verifyArguments, h, Fragment, memo, createElement: h };
  const source =
    `/** @jsxRuntime classic */\n/** @jsx h */\n/** @jsxFrag Fragment */\n` +
    `const { startQuery, verifyArguments: ${verifyName}, h, Fragment, memo, createElement } = globalThis.${id};\n` +
    code.replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/g, '').replace(/^declare function .*$/gm, '');
  const path = join(scratch, `${id}.tsx`);
  writeFileSync(path, source);
  return (await import(/* @vite-ignore */ path)) as Record<string, (props?: unknown) => unknown>;
}
const scratch = mkdtempSync(join(tmpdir(), 'tactiql-keys-run-'));

describe.each<BackendName>(['typescript', 'tsrs'])('a key of its own for a site, on %s', (backend) => {
  let root: string;
  let compilers: Record<'inline' | 'native', Compiler>;
  beforeAll(async () => {
    root = project({
      'Keys.tsx': components,
      'Refused.tsx': refused,
      // A component without a name, and one re-exported under another, rendered in a module of their own.
      'Badge.tsx': `import type { User } from './graphql';\nexport default function ({ user, size }: { user: User; size: number }) {\n  return <b>{user.avatar({ size })}</b>;\n}\n`,
      'faces.ts': `export { Chip as Face } from './Keys';\n`,
      'Elsewhere.tsx':
        `import { startQuery } from './graphql';\nimport Avatar from './Badge';\nimport { Face } from './faces';\n` +
        `export function Elsewhere() {\n  const viewer = startQuery().viewer;\n` +
        `  return viewer && <><Avatar user={viewer} size={1} /><Avatar user={viewer} size={2} /><Face user={viewer} size={3} /><Face user={viewer} size={4} /></>;\n}\n`,
    });
    compilers = {
      inline: await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false })),
      native: await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, fragmentArguments: 'native' }),
      ),
    };
  });
  afterAll(() => {
    compilers.inline.close();
    compilers.native.close();
  });

  const compile = (mode: 'inline' | 'native', name = 'Keys.tsx', verify = true) =>
    compilers[mode].transform(join(root, 'src', name), undefined, { verify })!;

  it.each(['inline', 'native'] as const)(
    'shows every size each site asks for (%s fragment arguments)',
    async (mode) => {
      const result = compile(mode);
      expect(
        failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.message}`),
      ).toEqual([]);
      const persisted = new Map(
        result.operations.map((operation) => [operation.name, operation.persistedDocument ?? operation.document]),
      );
      // Native: the persisted document (fragment arguments as the server takes them) is what runs.
      const module = await load(
        result.code!,
        mode === 'native' ? (artifact) => persisted.get(artifact.name)! : undefined,
      );
      expect(shown(module.Unrelated!())).toEqual(['img:avatar-24', 'img:avatar-96', 'user 0', 'img:avatar-24']);
      expect(shown(module.Twice!())).toEqual(['img:avatar-32', 'img:avatar-128', 'img:avatar-64']);
      expect(shown(module.Deep!())).toEqual(['todo 1', 'user 1', 'img:avatar-16', 'todo 1', 'user 1', 'img:avatar-64']);
      expect(shown(module.Listed!())).toEqual([
        'img:avatar-24',
        'img:avatar-96',
        'user 1',
        'img:avatar-24',
        'img:avatar-96',
        'user 2',
      ]);
      expect(shown(module.Nested!())).toEqual([
        'avatar-8',
        'avatar-80',
        'comment 0',
        ':',
        'avatar-1',
        'comment 0',
        ':',
        'avatar-3',
        'comment 1',
        ':',
        'avatar-3',
        'comment 2',
        ':',
        'avatar-3',
      ]);
      expect(shown(module.Memoized!())).toEqual(['img:avatar-24', 'img:avatar-96', 'user 0']);
      expect(shown(module.Destructured!())).toEqual(['img:avatar-7', 'img:avatar-70']);
      expect(shown(module.Guarded!({ big: false, n: 5 }))).toEqual(['img:avatar-5', 'img:avatar-6']);
      expect(shown(module.Guarded!({ big: true, n: 5 }))).toEqual(['img:avatar-20', 'user 0', 'img:avatar-6']);
    },
  );

  it(
    'keeps the original spread sites for verification when the sent query is shorter',
    async () => {
      const file = join(root, 'src', 'Keys.tsx');
      const compiler = await Compiler.create({ ...compilers.inline.config, optimizeQueries: true });
      try {
        const result = compiler.transform(file, undefined, { verify: true })!;
        const twice = result.operations.find((op) => op.name.endsWith('TwiceQuery'))!;
        expect(twice.optimized).toBe(true);
        expect(twice.document).toBe(compile('inline').operations.find((op) => op.name === twice.name)!.document);
        expect(twice.sent).not.toContain('fragment ');
        expect(twice.sent.match(/avatar\(size:/g)).toHaveLength(3);
        expect(result.code).toContain(JSON.stringify(twice.sent));
        const module = await load(result.code!);
        expect(shown(module.Twice!())).toEqual(['img:avatar-32', 'img:avatar-128', 'img:avatar-64']);
        expect(shown(module.Guarded!({ big: false, n: 5 }))).toEqual(['img:avatar-5', 'img:avatar-6']);
        expect(shown(module.Guarded!({ big: true, n: 5 }))).toEqual(['img:avatar-20', 'user 0', 'img:avatar-6']);

        const edit = (source: string) => {
          compiler.update({ overlay: { [file]: source } });
          return compiler.transform(file)!.operations.find((op) => op.name === twice.name)!.id;
        };
        expect(edit(components.replace('size={128}', 'size={127}'))).not.toBe(twice.id);
        expect(edit(components)).toBe(twice.id);
      } finally {
        compiler.close();
      }
    },
    compileLimit(4),
  );

  it('gives the native and the inline document the same response', () => {
    const inline = compile('inline', 'Keys.tsx', false);
    const native = compile('native', 'Keys.tsx', false);
    for (const operation of native.operations) {
      const twin = inline.operations.find((each) => each.name === operation.name)!;
      const variableValues = operation.name.endsWith('GuardedQuery')
        ? Object.fromEntries(
            operation.variables.map((variable) => [
              variable.name,
              variable.name.startsWith('include') || variable.type.startsWith('Boolean') ? true : 5,
            ]),
          )
        : {};
      const run = (document: string) =>
        executeSync({
          schema,
          document: parse(document, { experimentalFragmentArguments: true }),
          rootValue: rootValue(),
          variableValues,
        });
      const native = run(operation.persistedDocument ?? operation.document);
      expect(native.errors).toBeUndefined();
      expect(JSON.parse(JSON.stringify(native.data))).toEqual(JSON.parse(JSON.stringify(run(twin.document).data)));
    }
  });

  it('keeps TACTIQL2005 where the keys could not reach the reader, saying why', () => {
    for (const mode of ['inline', 'native'] as const) {
      const result = compile(mode, 'Refused.tsx');
      const errors = failures(result.diagnostics).map(
        (diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.message.split('\n').at(-1)}`,
      );
      const at = (text: string) => refused.split('\n').findIndex((line) => line.includes(text)) + 1;
      expect(errors, mode).toEqual([
        // Components by their names, not their fragments'.
        expect.stringMatching(
          new RegExp(
            `^${at('{Chip({ user')} TACTIQL2005 Chip is given the same object at .*: Chip is not rendered by name in JSX here`,
          ),
        ),
        expect.stringMatching(
          new RegExp(
            `^${at('<Whole user')} TACTIQL2005 .* through Chip .* through Whole .*Whole hands its props object on as a whole \\("Object\\.keys\\(props\\)"\\)`,
          ),
        ),
        expect.stringMatching(
          new RegExp(
            `^${at('<Rest user')} TACTIQL2005 .*Rest takes the rest of its props in its body \\("\\{ user, size, \\.\\.\\.rest \\} = props"\\).*destructure the props in the parameter list instead`,
          ),
        ),
        expect.stringMatching(
          new RegExp(`^${at('<Helper user')} TACTIQL2005 .*: Helper passes the value on to avatarOf in a call`),
        ),
        expect.stringMatching(
          new RegExp(
            `^${at('<Tasks user={viewer} limit={2}')} TACTIQL2005 .*Tasks names "user\\.tasks\\(\\{ limit \\}\\)" in insert\\.into`,
          ),
        ),
        expect.stringMatching(
          new RegExp(`^${at('<Feed user={viewer} size={2}')} TACTIQL2005 .*is the page of a feed of Feed's data`),
        ),
        // Props handed on whole to a child that needs a value of them: that one error, with the fix.
        expect.stringMatching(
          new RegExp(
            `^${at('<Inner {...props} />')} TACTIQL1012 <Inner> reads a field with its prop "size", .*"size" is not passed by name here: only the spread attribute could hold it.*pass each prop <Inner> takes by name, "size" among them: size=\\{size\\}\\.$`,
          ),
        ),
      ]);
      // Each refusal's help ends with its cause's recipe.
      const helps = failures(result.diagnostics)
        .filter((diagnostic) => diagnostic.code === 'TACTIQL2005')
        .map((diagnostic) =>
          diagnostic
            .help!.split('\n')
            .filter((line) => /^\S.*:$/.test(line))
            .at(-1),
        );
      expect(helps, mode).toEqual([
        'Render the component by name in JSX, where the compiler can pass it keys of its own:',
        'Destructure the props the component uses instead of handing the object on:',
        'Destructure the props the component uses instead of handing the object on:',
        'Read the field in the component, not in a function it passes the value to:',
        'Show a list that is inserted into with one set of arguments on one object:',
        'Load the feeds of one object with one page size:',
      ]);
    }
  });

  it('finds the sites of a component in other modules, imported without its name or under another', () => {
    const elsewhere = compile('inline', 'Elsewhere.tsx');
    expect(failures(elsewhere.diagnostics)).toEqual([]);
    expect(elsewhere.code).toMatch(
      /<Avatar user=\{viewer\} size=\{2\} \$tactiql=\{\{"avatar_8958ccf1":"avatar_[0-9a-f]{8}"\}\} \/>/,
    );
    expect(elsewhere.code).toMatch(
      /<Face user=\{viewer\} size=\{4\} \$tactiql=\{\{"avatar_8958ccf1":"avatar_[0-9a-f]{8}"\}\} \/>/,
    );
    // Each child reads its key through the prop.
    expect(compile('inline', 'Badge.tsx').code).toContain(
      'export default function ({ user, size, $tactiql: $tactiqlKeys }',
    );
    expect(compile('inline', 'Badge.tsx').code).toContain('$tactiqlKeys?.avatar_8958ccf1 ?? "avatar_8958ccf1"');
  });

  it('says at the read, in development, that a site passed keys the component did not get', async () => {
    const { code } = compile('inline');
    // A site's keys dropped on the way, as a wrapper that rebuilds the props would drop them.
    const dropped = code!.replace(/(<Card user=\{viewer\} size=\{96\}) \$tactiql=\{[^}]*\}\}/, '$1');
    expect(dropped).not.toBe(code);
    const droppedModule = await load(dropped);
    expect(() => droppedModule.Unrelated!()).toThrow(
      /"avatar" is read from the data of Keys_UnrelatedQuery at viewer under "avatar_8958ccf1".*the site at Keys\.tsx:\d+:\d+ renders this component and passes it the key "avatar_[0-9a-f]{8}"/,
    );
    // The same child twice: the value check finds the site.
    const twice = code!.replace(/(<Chip user=\{viewer\} size=\{128\}) \$tactiql=\{[^}]*\}\}/, '$1');
    expect(twice).not.toBe(code);
    const twiceModule = await load(twice);
    expect(() => twiceModule.Twice!()).toThrow(
      /with size = 128: the site at Keys\.tsx:\d+:\d+ renders this component with size = 128 and passes it the key/,
    );
    // A list under a key of its own: dropped, the list of the other site is read.
    const thread = code!.replace(/(<Thread todo=\{todo\} count=\{3\}) \$tactiql=\{[^}]*\}\}/, '$1');
    expect(thread).not.toBe(code);
    const threadModule = await load(thread);
    expect(() => threadModule.Nested!()).toThrow(
      /"comments" is read .* with first = 3: the site at Keys\.tsx:\d+:\d+ renders this component with first = 3 and passes it the key "comments_[0-9a-f]{8}"/,
    );
    // Below that list, reads are checked at the site's own place: a value that changed after the query started is caught there too.
    const changed = code!.replace('{ size: count })]}</li>', '{ size: count === 3 ? 4 : count })]}</li>');
    expect(changed).not.toBe(code);
    const own = /"comments_[0-9a-f]{8}":"(comments_[0-9a-f]{8})"/.exec(code!)![1];
    const changedModule = await load(changed);
    expect(() => changedModule.Nested!()).toThrow(
      new RegExp(
        `"avatar" is read from the data of Keys_NestedQuery at todo_58c353e4\\.${own}\\.0\\.author with size = 4, but .* with 3 for it`,
      ),
    );
  });

  it('says which key a read is under at each site, and why, in tactiql why and tactiql print', () => {
    const line = components.split('\n').findIndex((text) => text.includes('<figure>')) + 1;
    const column = components.split('\n')[line - 1]!.indexOf('avatar') + 1;
    const result = why(compilers.inline, join(root, 'src', 'Keys.tsx'), line, column)!;
    const unrelated = result.operations.find((inclusion) => inclusion.operation.name === 'Keys_UnrelatedQuery')!;
    expect(unrelated.path).toEqual(['viewer', expect.stringMatching(/^avatar_[0-9a-f]{8}$/)]);
    expect(unrelated.path[1]).not.toBe('avatar_8958ccf1');
    expect(unrelated.key).toEqual({
      key: unrelated.path[1],
      site: expect.stringMatching(/^Keys\.tsx:\d+:\d+$/),
      why: expect.stringMatching(/^avatar\(size: 24\) is read on the same object at Keys\.tsx:\d+:\d+$/),
    });
    expect(unrelated.sent).toEqual(['size: 96']);
    // Deeper, through a site that passes its values on: the key of the outer site.
    const chip =
      components.split('\n').findIndex((text) => text.includes("<img src={user.avatar({ size }) ?? ''} width")) + 1;
    const deep = why(compilers.inline, join(root, 'src', 'Keys.tsx'), chip, column)!.operations.filter(
      (inclusion) => inclusion.operation.name === 'Keys_DeepQuery',
    );
    expect(deep.map((inclusion) => [inclusion.path.join('.'), inclusion.sent, !!inclusion.key])).toEqual([
      ['todo_58c353e4.author.avatar_8958ccf1', ['size: 16'], false],
      [expect.stringMatching(/^todo_58c353e4\.author\.avatar_[0-9a-f]{8}$/), ['size: 64'], true],
    ]);
    // tactiql print: the document says it at the field.
    const printed = compile('inline', 'Keys.tsx', false).operations.find(
      (operation) => operation.name === 'Keys_UnrelatedQuery',
    )!;
    expect(printed.annotated).toMatch(
      /avatar_[0-9a-f]{8}: avatar\(size: 96\) +# own key of the site at Keys\.tsx:\d+:\d+: avatar\(size: 24\) is read on this object at Keys\.tsx:\d+:\d+/,
    );
  });

  it('gives a keyed field its row in print --json --fields, the read and why the alias is there', () => {
    const operation = compile('inline', 'Keys.tsx', false).operations.find(
      (each) => each.name === 'Keys_UnrelatedQuery',
    )!;
    const { rows } = operationFields(
      compilers.inline,
      operation,
      readIndex(compilers.inline, fieldModules([operation])),
    );
    const avatars = rows.filter((row) => row.field === 'avatar');
    const line = (text: string) => components.split('\n').findIndex((each) => each.includes(text)) + 1;
    const card = line('<Card user={viewer} size={96} />');
    // Chip, at both of its sites, holds the field's key; Card's read is under the site's own.
    expect(avatars.find((row) => row.path === 'viewer.avatar_8958ccf1')).toEqual({
      path: 'viewer.avatar_8958ccf1',
      on: 'User',
      field: 'avatar',
      because: [expect.objectContaining({ kind: 'read', line: line('width={size}'), via: ['Keys_Chip_user'] })],
    });
    expect(avatars.find((row) => row.path !== 'viewer.avatar_8958ccf1')).toEqual({
      path: expect.stringMatching(/^viewer\.avatar_[0-9a-f]{8}$/),
      on: 'User',
      field: 'avatar',
      because: [
        expect.objectContaining({ kind: 'read', line: line('<figure>'), via: ['Keys_Card_user'] }),
        {
          kind: 'siteKey',
          site: `Keys.tsx:${card}:${components.split('\n')[card - 1]!.indexOf('viewer} size={96}') + 1}`,
        },
      ],
    });
    expect(avatars).toHaveLength(2);
  });

  it('lists the key of each operation in tactiql why on a read the same child makes at a site with keys of its own and at one without', () => {
    // Chip's read: under the shared key in Unrelated and in Twice's first site, under keys of its own at Twice's later sites.
    const line = components.split('\n').findIndex((text) => text.includes('width={size}')) + 1;
    const column = components.split('\n')[line - 1]!.indexOf('avatar') + 1;
    const operations = why(compilers.inline, join(root, 'src', 'Keys.tsx'), line, column)!.operations;
    const rows = (name: string) =>
      operations
        .filter((each) => each.operation.name === name)
        .map((each) => [each.path.at(-1), each.sent, each.key?.site]);
    expect(rows('Keys_UnrelatedQuery')).toEqual([['avatar_8958ccf1', ['size: 24'], undefined]]);
    expect(rows('Keys_TwiceQuery')).toEqual([
      ['avatar_8958ccf1', ['size: 32'], undefined],
      [expect.stringMatching(/^avatar_[0-9a-f]{8}$/), ['size: 128'], expect.stringMatching(/^Keys\.tsx:\d+:\d+$/)],
      [expect.stringMatching(/^avatar_[0-9a-f]{8}$/), ['size: 64'], expect.stringMatching(/^Keys\.tsx:\d+:\d+$/)],
    ]);
    const keys = rows('Keys_TwiceQuery').map((row) => row[0]);
    expect(new Set(keys).size).toBe(3);
  });

  it('reads the shared key in a component rendered alone with a fixture, and both values from a fixture of the parent', async () => {
    const module = await load(compile('inline').code!);
    expect(
      shown(
        module.Card!({
          user: mock<object>({ name: 'n', avatar: ({ size }: { size: number }) => `a${size}` }),
          size: 7,
        }),
      ),
    ).toEqual(['img:a7', 'n']);
    expect(() => module.Card!({ user: mock<object>({ avatar: () => 'a' }), size: 7 })).toThrow(/has no "name"/);
  });
});
