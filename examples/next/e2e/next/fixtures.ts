/**
 * The routes the Next.js end-to-end test writes into the example: the fixtures under
 * src/app/e2e (their text in `fixtures/`, by what they show), written before anything builds and
 * removed after, and the routes and edits single tests add while a server runs or between two
 * builds (a route that reads more, modules with a hook, reads the compiler cannot follow). Every
 * path it writes is in `../generated.ts`, which the run removes as it starts and ends.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { GENERATED } from '../generated';
import { LATER_ROUTES } from './fixtures/later';
import { LAZY_ROUTES } from './fixtures/lazy-code';
import { PAGE_ROUTES } from './fixtures/pages';
import { VISITOR_ROUTES } from './fixtures/visitors';
import { root, tactiqlBin } from './harness';

/**
 * Routes of the test only (not of the example), written before anything builds and removed
 * after: they show how hydration behaves (see `FIXTURES`).
 */
export const FIXTURES_DIR = 'src/app/e2e';
const FIXTURES: Record<string, string> = { ...PAGE_ROUTES, ...VISITOR_ROUTES, ...LATER_ROUTES, ...LAZY_ROUTES };

/**
 * The routes of the Cache Components builds besides the fixtures' (\`*.cc.tsx\`, see \`env\`):
 * the app's layout and API, re-exported. The rest of the app has route segment config
 * (\`dynamic\`, \`revalidate\`, \`runtime\`) that Cache Components refuse.
 */
const CACHE_COMPONENTS_ROUTES: Record<string, string> = {
  'src/app/layout.cc.tsx': "export { default, metadata } from './layout';\n",
  'src/app/graphql/route.cc.ts': "export { DELETE, GET, PATCH, POST } from './route';\n",
};

for (const path of [FIXTURES_DIR, ...Object.keys(CACHE_COMPONENTS_ROUTES)]) if (!GENERATED.includes(path)) throw new Error(`${path} is not in GENERATED`);

export function writeFixtures(): void {
  for (const [file, text] of Object.entries(FIXTURES)) {
    mkdirSync(dirname(join(root, FIXTURES_DIR, file)), { recursive: true });
    writeFileSync(join(root, FIXTURES_DIR, file), text);
  }
  for (const [file, text] of Object.entries(CACHE_COMPONENTS_ROUTES)) writeFileSync(join(root, file), text);
}

/** Author.tsx, a client component given a snapshot by a server component, reads one more field. */
export const AUTHOR = 'src/app/todos/[id]/Author.tsx';
export const BIGGER = ['by {todo.author.name}', 'by {todo.author.name} <img id="big" src={todo.author.avatar({ size: 64 })} alt="" />'] as const;

/**
 * A route added while the server runs (or between two builds): a server component fetches
 * an existing definition and a new client component reads one more field of its data.
 */
export const ADDED = 'src/app/added';
export function addRoute(): { remove(): void } {
  mkdirSync(join(root, ADDED), { recursive: true });
  writeFileSync(
    join(root, ADDED, 'Reader.tsx'),
    `'use client';
import type { Todo } from '../../graphql';

export function Reader({ todo }: { todo: Todo }) {
  return <p id="added">{todo.author.avatar({ size: 48 })}</p>;
}
`,
  );
  writeFileSync(
    join(root, ADDED, 'page.tsx'),
    `import { getApi } from '../../api';
import { todoById } from '../../queries';
import { Reader } from './Reader';

export const dynamic = 'force-dynamic';

export default async function Added() {
  const todo = await getApi().fetch(todoById, 't1');
  return todo ? <Reader todo={todo} /> : null;
}
`,
  );
  return { remove: () => rmSync(join(root, ADDED), { recursive: true, force: true }) };
}
export const AVATAR_48 = 'avatar(size: 48)';

/** A module with a hook that only a client component imports; then a server component imports it too. */
const ISLAND = 'src/app/island';
export function addIsland(): { serverImports(): void; remove(): void } {
  const dir = join(root, ISLAND);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'Island.tsx'),
    `import { startQuery } from '../../graphql';
import { allTodos } from '../../queries';

export function Island() {
  return <p id="island">{startQuery(allTodos).length}</p>;
}
`,
  );
  writeFileSync(join(dir, 'Client.tsx'), `'use client';\nimport { Island } from './Island';\n\nexport function Client() {\n  return <Island />;\n}\n`);
  const page = (direct: boolean) =>
    `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../api';
import { QueryBoundary } from '../../graphql';
${direct ? "import { Island } from './Island';" : "import { Client } from './Client';"}

export const dynamic = 'force-dynamic';

export default function IslandPage() {
  return <Hydrate api={getApi()} url="/graphql"><QueryBoundary fallback={<p>Failed</p>}>${direct ? '<Island />' : '<Client />'}</QueryBoundary></Hydrate>;
}
`;
  writeFileSync(join(dir, 'page.tsx'), page(false));
  return {
    serverImports: () => writeFileSync(join(dir, 'page.tsx'), page(true)),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * A module with a hook that a page hands to a shell, a server component that does not import it:
 * one edit makes the shell render it and another re-exports it from a new route.
 */
const SHELLED = 'src/app/shelled';
export function addShelled(): { render(on: boolean): void; reexport(): void; remove(): void } {
  const dir = join(root, SHELLED);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'Island.tsx'),
    `import { startQuery } from '../../graphql';
import { allTodos } from '../../queries';

export function Island() {
  return <p id="island">{startQuery(allTodos).length}</p>;
}
`,
  );
  const shell = (on: boolean) => `import type { ComponentType } from 'react';

export function Shell({ Body }: { Body: ComponentType }) {
  return <div id="shell">${on ? '<Body />' : 'empty'}</div>;
}
`;
  writeFileSync(join(dir, 'Shell.tsx'), shell(false));
  writeFileSync(
    join(dir, 'page.tsx'),
    `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../api';
import { Island } from './Island';
import { Shell } from './Shell';

export const dynamic = 'force-dynamic';

export default function ShelledPage() {
  return <Hydrate api={getApi()} url="/graphql"><Shell Body={Island} /></Hydrate>;
}
`,
  );
  return {
    render: (on) => writeFileSync(join(dir, 'Shell.tsx'), shell(on)),
    reexport: () => {
      mkdirSync(join(dir, 'again'), { recursive: true });
      writeFileSync(join(dir, 'again', 'page.tsx'), "export { Island as default } from '../Island';\n");
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const UNCHECKED = 'src/app/unchecked';
for (const path of [ADDED, ISLAND, UNCHECKED]) if (!GENERATED.includes(path)) throw new Error(`${path} is not in GENERATED`);
export const UNCHECKED_WAYS = ['props', 'list', 'context', 'promise'] as const;
/**
 * Routes whose client components read a field through code the compiler cannot follow (a
 * JavaScript module outside the TypeScript project): the development check must name it,
 * however the data reached the component.
 */
export function addUnchecked(): { remove(): void } {
  const dir = join(root, UNCHECKED);
  mkdirSync(dir, { recursive: true });
  // Types that say less than the code reads: the compiler selects text by the declaration's
  // shape, and the JavaScript reads a field the document lacks, which only the guard can catch.
  writeFileSync(join(dir, 'secret.js'), 'export const secret = (value) => value.secret;\n');
  writeFileSync(join(dir, 'secret.d.ts'), 'export declare function secret(value: { text: string }): string;\n');
  // A parameter typed object says it may read anything: refused when it compiles (TACTIQL1352).
  writeFileSync(join(dir, 'opaque.js'), 'export const opaque = (value) => value.secret;\n');
  writeFileSync(join(dir, 'opaque.d.ts'), 'export declare function opaque(value: object): string;\n');
  writeFileSync(
    join(dir, 'Refused.tsx'),
    `'use client';
import type { Todo } from '../../graphql';
import { opaque } from './opaque.js';

export function Refused({ todo }: { todo: Todo }) {
  return <p>{todo.text}{opaque(todo)}</p>;
}
`,
  );
  mkdirSync(join(dir, 'refused'), { recursive: true });
  writeFileSync(
    join(dir, 'refused', 'page.tsx'),
    `import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { Refused } from '../Refused';

export const dynamic = 'force-dynamic';

export default async function RefusedPage() {
  const todo = await getApi().fetch(todoById, 't1');
  return todo && <Refused todo={todo} />;
}
`,
  );
  writeFileSync(
    join(dir, 'Readers.tsx'),
    `'use client';
import { createContext, use, useContext } from 'react';
import type { Todo } from '../../graphql';
import { secret } from './secret.js';

export function Promised({ todo }: { todo: Promise<Todo | null> }) {
  const value = use(todo);
  return <p>{value?.text}{value && secret(value)}</p>;
}

export function Props({ todo }: { todo: Todo }) {
  return <p>{todo.text}{secret(todo)}</p>;
}

export function List({ todos }: { todos: readonly Todo[] }) {
  return <p>{todos.map((todo) => todo.text)}{secret(todos[0]!)}</p>;
}

const Current = createContext<Todo | null>(null);

function Child() {
  const todo = useContext(Current);
  return <p>{todo && secret(todo)}</p>;
}

export function Context({ todo }: { todo: Todo }) {
  return <Current.Provider value={todo}><p>{todo.text}</p><Child /></Current.Provider>;
}
`,
  );
  for (const way of UNCHECKED_WAYS) {
    mkdirSync(join(dir, way), { recursive: true });
    const element = { list: '<List todos={todos} />', props: '<Props todo={todo} />', context: '<Context todo={todo} />', promise: '<Suspense><Promised todo={promise} /></Suspense>' }[way];
    writeFileSync(
      join(dir, way, 'page.tsx'),
      `import { getApi } from '../../../api';
import { allTodos, todoById } from '../../../queries';
import { Suspense } from 'react';
import { Context, List, Promised, Props } from '../Readers';

export const dynamic = 'force-dynamic';

export default async function ${way[0]!.toUpperCase() + way.slice(1)}Page() {
  const api = getApi();
  // Started, not awaited: a client component waits for it with use().
  const promise = api.fetch(todoById, 't1');
  const [todo, todos] = await Promise.all([api.fetch(todoById, 't1'), api.fetch(allTodos)]);
  if (!todo) return null;
  void Context; void List; void Promised; void Props; void Suspense; void promise; void todos;
  return ${element};
}
`,
    );
  }
  return { remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** What tactiql check says of the fixtures. */
export function notesOnTheFixtures(): void {
  // A server component's list always comes from a definition (api.fetch(definition)): the request
  // per row in /e2e/again is noted there too, by tactiql check of the page and its row alone.
  it('TACTIQL1349 on a server component\'s list whose rows (client components) call startQuery(todo): a request per row', () => {
    const check = spawnSync(process.execPath, [tactiqlBin, 'check', `${FIXTURES_DIR}/again/page.tsx`, `${FIXTURES_DIR}/again/Row.tsx`], { cwd: root, encoding: 'utf8' });
    expect(check.stdout + check.stderr).toContain('TACTIQL1349');
  });
}
