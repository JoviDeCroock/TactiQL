/**
 * Sites with keys of their own (`KeyPlan` in the compiler's link.ts), compiled from the
 * test app's `src/keys` and rendered with React and the whole runtime: one user's avatar
 * at two sizes in one query, read by two sites of one component and by two components,
 * in a list, in a feed's items, through optimistic values, inserts, removals and typed
 * patches, on the document cache and on Graphcache with the generated options, on
 * fixtures `tactiql print --fixture` prints and on fixtures written by hand. The development
 * guard and the argument check are on: a read under the wrong key throws.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { Window } from 'happy-dom';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  type Compiler,
  fixturesOf,
  generateGraphcacheModule,
  SchemaModel,
  schemaTable,
  screenFixtureOf,
  type BackendName,
} from '../../compiler/src/index.ts';
import { app, cleanCompiled, fixtureCompiler, compileFixtures } from './compiled.ts';
import { until } from './scenarios.ts';
import { mock, mockClientOf, type SchemaTable } from '../src/testing.ts';

// react-dom decides whether it can use the DOM when it loads, so the window comes first.
const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MouseEvent'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { Provider } = await import('../src/react.ts');
type Client = import('@urql/core').Client;

const sdl = readFileSync(join(app, 'schema.graphql'), 'utf8');
const table = schemaTable(SchemaModel.fromSDL(sdl)) as SchemaTable;

class Boundary extends React.Component<{ children?: unknown }, { error: Error | undefined }> {
  override state = { error: undefined as Error | undefined };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    return this.state.error
      ? React.createElement('p', { id: 'error' }, `error: ${this.state.error.message}`)
      : (this.props.children as never);
  }
}

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLElement;

/** Renders a compiled screen on a client: what it shows, through `faces()`. */
function render(component: unknown, client: Client, props: Record<string, unknown> = {}): void {
  container = window.document.createElement('div') as unknown as HTMLElement;
  window.document.body.appendChild(container as never);
  root = createRoot(container);
  root.render(
    React.createElement(
      Provider,
      { value: client },
      React.createElement(
        Boundary,
        null,
        React.createElement(React.Suspense, { fallback: 'loading' }, React.createElement(component as never, props)),
      ),
    ),
  );
}

/** The avatars shown, in order (`size:value`), or the error the boundary caught. */
function faces(): string[] {
  const error = container.querySelector('#error');
  if (error) return [error.textContent ?? ''];
  return [...container.querySelectorAll('i, b')].map((element) => element.textContent ?? '');
}

const click = (id: string) => (container.querySelector(`#${id}`) as unknown as { click(): void }).click();

afterEach(() => {
  root?.unmount();
  root = undefined;
  container?.remove();
});
afterAll(() => cleanCompiled());

/** A user whose avatar names the user and the size asked for. */
const user = (n: number) => ({
  id: `u${n}`,
  name: `user ${n}`,
  avatar: ({ size }: { size: number }) => `a${n}-${size}`,
  todos: [],
});
const todo = (id: string, n: number) => ({ id, text: `todo ${id}`, done: false, comments: [], author: user(n) });

/** Answers held until the test lets them go, so optimistic values show. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, wait: <T>(value: T) => opened.then(() => value) };
}

function fixture(hold = gate()) {
  const todos = [todo('1', 1), todo('2', 2)];
  const pages = [todo('p1', 3), todo('p2', 4), todo('p3', 5)];
  return {
    query: {
      viewer: { ...user(0), todos },
      todoPages: ({ first, after }: { first: number; after?: string | null }) => {
        const start = after ? pages.findIndex((each) => each.id === after) + 1 : 0;
        const slice = pages.slice(start, start + first);
        return {
          edges: slice.map((node) => ({ cursor: node.id, node })),
          pageInfo: { hasNextPage: start + first < pages.length, endCursor: slice.at(-1)?.id ?? null },
        };
      },
    },
    mutation: {
      updateTodo: ({ input }: { input: { id: string; text: string } }) =>
        hold.wait({ ...todos.find((each) => each.id === input.id)!, text: input.text }),
      deleteTodo: () => hold.wait(true),
      addTodo: ({ text }: { text: string }) => hold.wait({ ...todo('n1', 7), text }),
      clearCompleted: () => hold.wait(0),
    },
  };
}

async function graphcacheExchange() {
  const code = generateGraphcacheModule(SchemaModel.fromSDL(sdl), { keyFields: ['id'], schema: false });
  const { graphcache } = (await import(
    `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(code)).toString('base64')}`
  )) as { graphcache: object };
  const { normalizedCache: cacheExchange } = await import('../src/graphcache.ts');
  // The test app compiles without keyFields: its users are embedded.
  return cacheExchange({ ...graphcache, keys: { User: () => null } });
}

describe.each<BackendName>(['typescript', 'tsrs'])('sites with keys of their own, rendered (%s)', (backend) => {
  let module: Record<string, unknown>;
  let compiler: Compiler;
  beforeAll(async () => {
    // `src/keys` compiles to the same modules in a project of its own as in the whole app, without the app's analysis.
    compiler = await fixtureCompiler(backend, ['keys']);
    const { out, errors } = compileFixtures(compiler, 'keys');
    expect(errors.map((error) => `${error.file.split('/src/')[1]}:${error.line} ${error.code}`)).toEqual([
      'keys/sharedErrors.tsx:10 TACTIQL2005',
    ]);
    module = await import(/* @vite-ignore */ join(out, 'Faces.tsx'));
  }, compileLimit(10));
  afterAll(() => compiler?.close());

  it('shows each size a site asks for, on a fixture written with field functions', async () => {
    render(module.Header, mockClientOf(table, fixture() as never));
    await until(() => expect(faces()).toEqual(['96:a0-96', '24:a0-24']));
    root!.unmount();
    render(module.Mixed, mockClientOf(table, fixture() as never));
    await until(() => expect(faces()).toEqual(['24:a0-24', '48:a0-48']));
  });

  it('answers every size from one value written for the field', async () => {
    const plain = fixture();
    render(
      module.Header,
      mockClientOf(table, { query: { viewer: { ...plain.query.viewer, avatar: 'pic' } } } as never),
    );
    await until(() => expect(faces()).toEqual(['96:pic', '24:pic']));
  });

  it('renders each screen on the fixture tactiql print --fixture prints for it', async () => {
    const shown: Record<string, string[]> = {
      Header: ['96:avatar', '24:avatar'],
      Mixed: ['24:avatar', '48:avatar'],
      Rows: ['16:avatar', '64:avatar'],
      Paged: ['8:avatar', '80:avatar'],
    };
    for (const [name, expected] of Object.entries(shown)) {
      const printed = screenFixtureOf(compiler, name, { files: [join(compiler.config.root, 'src/keys/Faces.tsx')] })!;
      const client = new Function('mockClient', `return ${printed.code};`)((value: object) =>
        mockClientOf(table, value as never),
      ) as Client;
      render(module[name], client);
      // A plain value answers every size: each site shows it.
      await until(() => expect([name, faces()]).toEqual([name, expected]));
      root!.unmount();
    }
  });

  it('renders the child alone on the mock() fixture printed for it, without the keys', async () => {
    const [printed] = fixturesOf(compiler, 'Face');
    expect(printed!.code).toBe("mock<User>({ avatar: 'avatar' })");
    const value = new Function('mock', `return ${stripTypeScriptTypes(printed!.code)};`)(mock);
    render(module.Face, mockClientOf(table, {} as never), { user: value, size: 5 });
    await until(() => expect(faces()).toEqual(['5:avatar']));
    root!.unmount();
    render(module.Face, mockClientOf(table, {} as never), {
      user: mock({ avatar: ({ size }: { size: number }) => `own-${size}` }),
      size: 5,
    });
    await until(() => expect(faces()).toEqual(['5:own-5']));
  });

  it.each(['document cache', 'Graphcache'])(
    'keeps both sizes in a list through an edit, an insert, a removal and a typed patch (%s)',
    async (cache) => {
      const hold = gate();
      const exchanges = cache === 'Graphcache' ? [await graphcacheExchange()] : undefined;
      render(module.Rows, mockClientOf(table, fixture(hold) as never, exchanges ? { exchanges } : {}));
      const both = ['16:a1-16', '64:a1-64', '16:a2-16', '64:a2-64'];
      await until(() => expect(faces()).toEqual(both));
      click('rename-1');
      await until(() => expect(container.textContent).toContain('renamed'));
      expect(faces()).toEqual(both);
      click('add');
      // The inserted value writes avatar once: every size shows it.
      await until(() => expect(faces()).toEqual(['16:pic', '64:pic', ...both]));
      click('remove-2');
      await until(() => expect(faces()).toEqual(['16:pic', '64:pic', '16:a1-16', '64:a1-64']));
      click('clear');
      await until(() => expect(container.textContent).toContain('cleared 1'));
      expect(faces()).toEqual(['16:pic', '64:pic', '16:a1-16', '64:a1-64']);
      hold.open();
      // The server's answers: each size its own again, the new todo's author's too.
      await until(() => expect(faces()).not.toContain('16:pic'));
      expect(faces()).toContain('64:a1-64');
    },
  );

  it("shows both sizes in a feed's items, on page one and on the pages loadMore() adds", async () => {
    render(module.Paged, mockClientOf(table, fixture() as never));
    await until(() => expect(faces()).toEqual(['8:a3-8', '80:a3-80']));
    click('more');
    await until(() => expect(faces()).toEqual(['8:a3-8', '80:a3-80', '8:a4-8', '80:a4-80']));
  });
});
