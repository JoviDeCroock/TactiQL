/**
 * Live queries compiled by the tactiql compiler and run on this runtime: every operation
 * variable is computed inside the live query's tracked scope, so a signal a reader's
 * condition or field argument reads runs it again (keeping the argument's data, stale,
 * meanwhile); its own signals are never variables of its own operation. Each case runs as a
 * development build (the development check and guard on) and as a production build, on
 * both compiler backends, in an effect, in Preact components and in server renders.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackendName } from '../../compiler/src/index.ts';
import { cleanUp, project, type Project } from './live-build.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { effect } = await import('@preact/signals-core');
const { h, render } = await import('preact');
const { act } = await import('preact/test-utils');
const { renderToString } = await import('preact-render-to-string');
const { isStale, refetch } = await import('../src/signals.ts');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const FILES: Record<string, string> = {
  'queries.ts': `import { computed, signal } from '@preact/signals';
import { client } from './client';
import { connect, defineQuery } from './graphql';

export const api = connect(client);
export const includeQuery = defineQuery((query, id: string) => query.todo({ id }));
export const loadingQuery = defineQuery((query, id: string) => query.todo({ id: \`\${id}\` }));
export const argumentQuery = defineQuery((query, id: string) => query.todo({ id: id + '' }));
export const propsQuery = defineQuery((query, id: string) => query.todo({ id: '' + id }));

export const selected = signal('1');
export const details = signal(false);
export const size = signal(5);
export const more = computed(() => details.value && size.value > 2);
export const config = { locale: 'en' };

export const label = signal('first');
export const labelQuery = defineQuery((query, label: string) => (label === 'all' ? query.todos().map((todo) => todo.text).join(',') : \`No todos for \${label}\`));

export const included = api.live(includeQuery, selected);
export const labelled = api.live(labelQuery, label);
export const loadingTodo = api.live(loadingQuery, selected);
export const argued = api.live(argumentQuery, selected);
export const propped = api.live(propsQuery, selected);
`,
  'include.tsx': `import type { Todo, User } from './graphql';
import { details, included, more } from './queries';

function row(todo: Todo) {
  return [todo.text, details.value && todo.author?.name];
}
function who(user: User) {
  return details.value ? user.avatar({ size: 8 }) : user.id;
}
function nested(todo: Todo) {
  return [todo.author ? who(todo.author) : null, details.peek() ? todo.tags?.join('') : todo.id, more.value ? todo.note() : null];
}
export function view() {
  const todo = included.data.value;
  return todo ? [...row(todo), ...nested(todo)] : null;
}

function Tags({ todo }: { todo: Todo }) {
  // While the answer for details is on its way, tags is not there yet: read with ?.
  return <p>{todo.id} {details.value && todo.done ? 'done' : 'open'} {details.value && todo.tags?.join(', ')}</p>;
}
export function App() {
  const todo = included.data.value;
  return todo ? <Tags todo={todo} /> : <p>Loading</p>;
}
`,
  'loading.tsx': `import type { Todo } from './graphql';
import { loadingTodo } from './queries';

function Tags({ todo }: { todo: Todo }) {
  return loadingTodo.loading.value ? <p>Refreshing</p> : <p>{todo.tags.join(', ')}</p>;
}
function row(todo: Todo) {
  return loadingTodo.error.value ? todo.id : todo.text;
}
export function App() {
  const todo = loadingTodo.data.value;
  return todo ? <section><Tags todo={todo} />{row(todo)}</section> : <p>Loading</p>;
}
`,
  'argument.ts': `import type { Todo } from './graphql';
import { argued, config, size } from './queries';

function first(todo: Todo) {
  return todo.comments({ first: size.value }).length;
}
// A signal's value passed on as a field argument: computed where the live query runs too.
function firstOf(todo: Todo, count: number) {
  return todo.comments({ first: count }).length;
}
export function view() {
  const todo = argued.data.value;
  return todo ? [first(todo), argued.data.value?.note({ locale: config.locale }), firstOf(todo, size.value + 1)] : null;
}
`,
  'props.tsx': `import { useState } from 'preact/hooks';
import type { Todo } from './graphql';
import { propped } from './queries';

function Tags({ todo, open }: { todo: Todo; open: boolean }) {
  return open ? <p>{todo.tags.join(', ')}</p> : <p>closed</p>;
}
export let toggle = () => {};
export function App() {
  const [open, setOpen] = useState(false);
  toggle = () => setOpen((value) => !value);
  const todo = propped.data.value;
  return todo ? <section><Tags todo={todo} open={open} />{open && todo.note()}</section> : null;
}
`,
};

interface Queries {
  selected: { value: string };
  details: { value: boolean };
  size: { value: number };
  config: { locale: string };
  included: Live;
  loadingTodo: Live;
  argued: Live;
  propped: Live;
  label: { value: string };
  labelled: Live;
  api: { preload(definition: unknown, arg: unknown): Promise<void> };
  includeQuery: unknown;
}
interface Live {
  data: { value: unknown; peek(): unknown };
  loading: { value: boolean; peek(): boolean };
  error: { value: Error | undefined };
  dispose(): void;
}

afterAll(cleanUp);

describe.each<BackendName>(['typescript', 'tsrs'])('live queries compiled on %s', (backend) => {
  let compiled: Project;

  beforeAll(async () => {
    compiled = await project('live', backend, FILES);
  });
  afterAll(() => compiled.close());

  it('compiles without a diagnostic', () => {
    expect(compiled.diagnostics).toEqual([]);
  });

  describe.each([
    ['development', true],
    ['production', false],
  ] as const)('as a %s build', (_mode, verify) => {
    /** The modules of a fresh build: new signals and live queries, on a new client. */
    const load = async <T>(entry: string) => {
      compiled.sent.length = 0;
      const build = compiled.build({ verify });
      return { queries: await build.load<Queries>('queries.ts'), module: await build.load<T>(entry), build };
    };

    it('a condition on another signal, in functions that receive the data (frag-include, nested, peek, a computed): one request per change, the data stale meanwhile, no throw', async () => {
      const { queries, module } = await load<{ view(): unknown[] | null }>('include.tsx');
      const seen: unknown[] = [];
      const stop = effect(() => void seen.push(module.view()));
      await until(() => expect(queries.included.loading.peek()).toBe(false));
      expect(module.view()).toEqual(['todo 1', false, 'u1', '1', null]);
      queries.details.value = true;
      // Still the argument's data, stale until the answer for details is in.
      expect(isStale(queries.included)).toBe(true);
      expect(queries.included.loading.peek()).toBe(true);
      expect(module.view()).toEqual(['todo 1', undefined, undefined, undefined, undefined]);
      await until(() => expect(queries.included.loading.peek()).toBe(false));
      expect(module.view()).toEqual(['todo 1', 'user 1', 'avatar-8', 'ab', 'note ']);
      expect(isStale(queries.included)).toBe(false);
      queries.size.value = 1;
      await until(() => expect(queries.included.loading.peek()).toBe(false));
      expect(module.view()).toEqual(['todo 1', 'user 1', 'avatar-8', 'ab', null]);
      expect(
        compiled.sent.filter((each) => each.operation === 'queries_includeQueryQuery').map((each) => each.variables),
      ).toEqual([
        { id: '1', details: false, not_details: true, more: false },
        { id: '1', details: true, not_details: false, more: true },
        { id: '1', details: true, not_details: false, more: false },
      ]);
      expect(seen.every((each) => each === null || Array.isArray(each))).toBe(true);
      stop();
    });

    it('an argument that sends nothing, changed to another that sends nothing: the callback reads the new one, and subscribers are told', async () => {
      const { queries } = await load<unknown>('queries.ts');
      const seen: unknown[] = [];
      const stop = effect(() => void seen.push(queries.labelled.data.value));
      expect(queries.labelled.data.peek()).toBe('No todos for first');
      queries.label.value = 'second';
      expect(queries.labelled.data.peek()).toBe('No todos for second');
      expect(seen).toEqual(['No todos for first', 'No todos for second']);
      expect(compiled.sent).toEqual([]);
      queries.label.value = 'all';
      await until(() => expect(queries.labelled.data.peek()).toBe('todo 1,todo 2,todo 3'));
      queries.label.value = 'third';
      expect(queries.labelled.data.peek()).toBe('No todos for third');
      expect(compiled.sent.length).toBe(1);
      stop();
    });

    it('a field argument from a module-level signal (R1), read or passed on to a function: runs again, the old value read stale meanwhile; a module object is read when it runs, until refetch()', async () => {
      const { queries, module } = await load<{ view(): unknown[] | null }>('argument.ts');
      const stop = effect(() => void module.view());
      await until(() => expect(queries.argued.loading.peek()).toBe(false));
      expect(module.view()).toEqual([5, 'note en', 6]);
      queries.size.value = 2;
      expect(module.view()).toEqual([5, 'note en', 6]);
      await until(() => expect(module.view()).toEqual([2, 'note en', 3]));
      // Not a signal: not followed (a read now would get the old locale's note; the development check says so).
      queries.config.locale = 'fr';
      await sleep(30);
      expect(compiled.sent.length).toBe(2);
      if (verify)
        expect(() => module.view()).toThrow(
          'is read only when the live query runs: call refetch() on it after changing the value',
        );
      // refetch() runs the definition with what it holds now.
      await refetch(queries.argued);
      expect(module.view()).toEqual([2, 'note fr', 3]);
      expect(compiled.sent.map((each) => each.variables)).toEqual([
        { id: '1', locale: 'en', count: 6, size: 5 },
        { id: '1', locale: 'en', count: 3, size: 2 },
        { id: '1', locale: 'fr', count: 3, size: 2 },
      ]);
      stop();
    });

    it("in Preact components: the guide's details pattern (and-details) and conditions on the live query's own loading and error", async () => {
      const { queries, module, build } = await load<{ App(): unknown }>('include.tsx');
      const loading = await build.load<{ App(): unknown }>('loading.tsx');
      const root = document.createElement('div');
      document.body.appendChild(root as never);
      await act(() =>
        render(h('div', null, h(module.App as never, null), h(loading.App as never, null)), root as never),
      );
      await until(() => expect(root.textContent).toBe('1 open a, btodo 1'));
      await act(() => void (queries.details.value = true));
      await until(() => expect(root.textContent).toBe('1 open a, ba, btodo 1'));
      await act(() => render(null, root as never));
    });

    it("a condition on a reader component's own props and state is widened: the field is fetched whatever it says", async () => {
      const { module } = await load<{ App(): unknown; toggle(): void }>('props.tsx');
      const root = document.createElement('div');
      await act(() => render(h(module.App as never, null), root as never));
      await until(() => expect(root.textContent).toBe('closed'));
      const requests = compiled.sent.length;
      await act(() => (module as unknown as { toggle(): void }).toggle());
      expect(root.textContent).toBe('a, bnote ');
      expect(compiled.sent.length).toBe(requests);
      await act(() => render(null, root as never));
    });

    it('server render (nothing watches): after a preload the data is there; a changed condition keeps it, stale, rather than going back to loading', async () => {
      const { queries, module } = await load<{ App(): unknown }>('include.tsx');
      await queries.api.preload(queries.includeQuery, '1');
      expect(renderToString(h(module.App as never, null))).toBe('<p>1 open </p>');
      queries.details.value = true;
      expect(renderToString(h(module.App as never, null))).toBe('<p>1 open </p>');
      expect(isStale(queries.included)).toBe(true);
      await queries.api.preload(queries.includeQuery, '1');
      expect(renderToString(h(module.App as never, null))).toBe('<p>1 open a, b</p>');
      expect(compiled.sent.length).toBe(2);
    });
  });
});

/**
 * `tactiql print --fixture` for a component that reads a live query itself: the printed
 * `mockLive(current, mock<Todo>(...))`, pasted into a test, type-checks and renders the
 * component and the children it hands the data to.
 */
describe.each<BackendName>(['typescript', 'tsrs'])(
  'a fixture printed for a reader of a live query on %s',
  (backend) => {
    const TITLE = `import type { ReadonlySignal } from '@preact/signals';
import type { Todo, User } from './graphql';
import { current } from './queries';

function Author({ user }: { user: User }) {
  return <b>{user.name}</b>;
}
export function TodoView({ data }: { data: ReadonlySignal<Todo | null | undefined> }) {
  const todo = data.value;
  return <article>{todo?.comments({ first: 2 }).map((comment) => <p key={comment.id}>{comment.body}</p>)}</article>;
}
export function TodoTitle() {
  if (current.loading.value) return <p>Loading</p>;
  const author = current.data.value?.author;
  return <h1>{current.data.value?.text} by {author && <Author user={author} />}<TodoView data={current.data} /></h1>;
}
`;
    const QUERIES = `import { signal } from '@preact/signals';
import { client } from './client';
import { connect, defineQuery } from './graphql';

export const api = connect(client);
export const todo = defineQuery((query, id: string) => query.todo({ id }));
export const selected = signal('1');
export const current = api.live(todo, selected);
`;
    const test = (printed: string) => `import { renderToString } from 'preact-render-to-string';
import { mock, mockLive } from '@tactiql/runtime/testing';
import type { Todo } from './graphql';
import { current } from './queries';
import { TodoTitle } from './title';

export function run(): string {
  const restore = ${printed};
  try {
    return renderToString(<TodoTitle />);
  } finally {
    restore();
  }
}
`;
    let compiled: Project;
    beforeAll(async () => {
      compiled = await project('fixture', backend, {
        'queries.ts': QUERIES,
        'title.tsx': TITLE,
        'title.test.tsx': test('() => {}'),
      });
    });
    afterAll(() => compiled.close());

    it('prints mockLive() with every field the component and its children read, which type-checks and renders', async () => {
      const { fixturesOf } = await import('../../compiler/src/index.ts');
      const printed = fixturesOf(compiled.compiler, 'TodoTitle').map((fixture) => fixture.code);
      expect(printed).toEqual([
        "mockLive(current, mock<Todo>({ author: { name: 'name' }, text: 'text', comments: [{ id: '1', body: 'body' }] }))",
      ]);
      const file = join(compiled.root, 'src', 'title.test.tsx');
      writeFileSync(file, test(printed[0]!));
      compiled.compiler.update({ overlay: { [file]: readFileSync(file, 'utf8') } });
      // Type-checked against the runtime's published types: the printed fixture is the same on both backends (above), so once.
      if (backend === 'typescript') {
        const dist = join(import.meta.dirname, '..', 'dist');
        writeFileSync(
          join(compiled.root, 'tsconfig.check.json'),
          JSON.stringify({
            extends: './tsconfig.json',
            compilerOptions: {
              paths: { '@tactiql/runtime': [join(dist, 'index.d.ts')], '@tactiql/runtime/*': [join(dist, '*.d.ts')] },
            },
          }),
        );
        const tsc = join(import.meta.dirname, '..', '..', '..', 'node_modules', '.bin', 'tsc');
        const checked = spawnSync(tsc, ['--noEmit', '-p', join(compiled.root, 'tsconfig.check.json')], {
          encoding: 'utf8',
        });
        expect(checked.stdout + checked.stderr).toBe('');
        expect(checked.status).toBe(0);
      }
      for (const verify of [true, false]) {
        const { load } = compiled.build({ verify });
        const { run } = await load<{ run(): string }>('title.test.tsx');
        expect(run()).toBe('<h1>text by <b>name</b><article><p>body</p></article></h1>');
      }
      expect(compiled.sent).toEqual([]);
    });
  },
);
