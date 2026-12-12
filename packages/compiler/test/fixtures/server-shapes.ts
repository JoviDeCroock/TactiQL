/**
 * The shapes in which a Next.js app (the app router) runs a project's code on the server, one
 * route (or module) per shape, each with a hook in it: whether TACTIQL1185 reports the hook, and
 * what `next dev` (Next.js 16.5, Turbopack) does with it at request time. Written into a copy
 * of the `rsc` fixture by `server-shapes.test.ts`; the cases started from a QA probe that
 * compared the two (`c01` ... `c45` are its numbers).
 *
 * `flagged`: where TACTIQL1185 must be, as `file:line` under `src/` (empty: nowhere in the case).
 * `runtime`: what `next dev` did, with TACTIQL1185 off, when the route was requested (the
 * action invoked by its id, the intercepting route by a client navigation's request, the
 * proxy and instrumentation on any request): `error` is the runtime's own error on the
 * server ("startQuery() runs in a client component, and this is a server component");
 * `renders` is not that error: the hook runs in client components only (their HTML pass and
 * the browser; with no provider in these routes, the HTML pass logs urql's "No client");
 * `never` is code Next.js never runs; `refused` is a module Next.js does not compile.
 */
import { dirname, join, relative } from 'node:path';

export interface Shape {
  id: string;
  /** What the case is, in a few words. */
  shape: string;
  files: Record<string, string>;
  flagged: string[];
  runtime: 'error' | 'renders' | 'never' | 'refused';
  /** What the runtime does, when it says more than `runtime`. */
  note?: string;
}

/** An import path from one file under `src/` to another. */
const rel = (from: string, to: string) => {
  let path = relative(dirname(join('src', from)), join('src', to));
  if (!path.startsWith('.')) path = `./${path}`;
  return path;
};
const imports = (file: string) => `import { startQuery } from '${rel(file, 'graphql')}';\nimport { allTodos } from '${rel(file, 'queries')}';\n`;
/** A component with a hook on line 4, no `'use client'`. */
export const hook = (file: string, name: string) =>
  `${imports(file)}export function ${name}() {\n  const todos = startQuery(allTodos);\n  return <p>{todos.map((todo) => todo.text).join()}</p>;\n}\nexport default ${name};\n`;
/** A function with a hook on line 4, called by others. */
const useTitles = (file: string, name: string) =>
  `${imports(file)}export function ${name}() {\n  return startQuery(allTodos).map((todo) => todo.text);\n}\n`;
/** A route file's default export with the hook in it, on line 5. */
const direct = (file: string, name: string) =>
  `import type { ReactNode } from 'react';\n${imports(file)}export default function ${name}({ children }: { children?: ReactNode }) {\n  const todos = startQuery(allTodos);\n  return <div>{todos.map((todo) => todo.text).join()}{children}</div>;\n}\n`;

const shapes: Shape[] = [];
const add = (id: string, shape: string, runtime: Shape['runtime'], flagged: string[], files: Record<string, string>, note?: string) =>
  shapes.push({ id, shape, files, flagged, runtime, ...(note ? { note } : {}) });

// --- rendered and called directly (what was always followed) -------------------------------
add('c01', 'a component the page renders', 'error', ['app/c01/Hook.tsx:4'], {
  'app/c01/Hook.tsx': hook('app/c01/Hook.tsx', 'Hook01'),
  'app/c01/page.tsx': `import { Hook01 } from './Hook';\nexport default function Page() { return <Hook01 />; }\n`,
});
add('c04', 'through a barrel: export * from', 'error', ['app/c04/Hook.tsx:4'], {
  'app/c04/Hook.tsx': hook('app/c04/Hook.tsx', 'Hook04'),
  'app/c04/index.ts': `export * from './Hook';\n`,
  'app/c04/page.tsx': `import { Hook04 } from './index';\nexport default function Page() { return <Hook04 />; }\n`,
});
add('c08', 'a component as children', 'error', ['app/c08/Hook.tsx:4'], {
  'app/c08/Hook.tsx': hook('app/c08/Hook.tsx', 'Hook08'),
  'app/c08/Shell.tsx': `import type { ReactNode } from 'react';\nexport function Shell({ children }: { children: ReactNode }) { return <div>{children}</div>; }\n`,
  'app/c08/page.tsx': `import { Hook08 } from './Hook';\nimport { Shell } from './Shell';\nexport default function Page() { return <Shell><Hook08 /></Shell>; }\n`,
});
add('c28', 'a function of another module, called', 'error', ['app/c28/useTitles.ts:4'], {
  'app/c28/useTitles.ts': useTitles('app/c28/useTitles.ts', 'useTitles28'),
  'app/c28/page.tsx': `import { useTitles28 } from './useTitles';\nexport default function Page() { return <p>{useTitles28().join()}</p>; }\n`,
});
add('c31', 'a namespace import: <UI.Hook />', 'error', ['app/c31/Hook.tsx:4'], {
  'app/c31/Hook.tsx': hook('app/c31/Hook.tsx', 'Hook31'),
  'app/c31/page.tsx': `import * as UI from './Hook';\nexport default function Page() { return <UI.Hook31 />; }\n`,
});
add('c33', 'export default memo(Page)', 'error', ['app/c33/page.tsx:5'], {
  'app/c33/page.tsx': `import { memo } from 'react';\n${imports('app/c33/page.tsx')}function Page33() {\n  const todos = startQuery(allTodos);\n  return <p>{todos.map((todo) => todo.text).join()}</p>;\n}\nexport default memo(Page33);\n`,
});
add('c41', "an inline 'use server' function in a page", 'error', ['app/c41/useTitles.ts:4'], {
  'app/c41/useTitles.ts': useTitles('app/c41/useTitles.ts', 'useTitles41'),
  'app/c41/page.tsx': `import { useTitles41 } from './useTitles';\nexport default function Page() {\n  async function save() {\n    'use server';\n    useTitles41();\n  }\n  return <form action={save}><button>save</button></form>;\n}\n`,
}, 'when the form is submitted');
add('c44', 'a render prop', 'error', ['app/c44/Hook.tsx:4'], {
  'app/c44/Hook.tsx': hook('app/c44/Hook.tsx', 'Hook44'),
  'app/c44/List.tsx': `import type { ReactNode } from 'react';\nexport function List({ render }: { render: () => ReactNode }) { return <div>{render()}</div>; }\n`,
  'app/c44/page.tsx': `import { Hook44 } from './Hook';\nimport { List } from './List';\nexport default function Page() { return <List render={() => <Hook44 />} />; }\n`,
});

// --- route files by their place (item 1) -----------------------------------------------------
add('c13', 'a route group: (group)/page.tsx', 'error', ['app/(group)/c13/Hook.tsx:4'], {
  'app/(group)/c13/Hook.tsx': hook('app/(group)/c13/Hook.tsx', 'Hook13'),
  'app/(group)/c13/page.tsx': `import { Hook13 } from './Hook';\nexport default function Page() { return <Hook13 />; }\n`,
});
add('c14', 'a parallel route: @slot/page.tsx', 'error', ['app/c14/@slot/Hook.tsx:4'], {
  'app/c14/@slot/Hook.tsx': hook('app/c14/@slot/Hook.tsx', 'Hook14'),
  'app/c14/@slot/page.tsx': `import { Hook14 } from './Hook';\nexport default function Slot() { return <Hook14 />; }\n`,
  'app/c14/layout.tsx': `import type { ReactNode } from 'react';\nexport default function Layout({ children, slot }: { children: ReactNode; slot: ReactNode }) { return <div>{children}{slot}</div>; }\n`,
  'app/c14/page.tsx': `export default function Page() { return <p>c14</p>; }\n`,
});
add('c15', 'an intercepting route: (.)photo/page.tsx', 'error', ['app/c15/(.)photo/Hook.tsx:4'], {
  'app/c15/(.)photo/Hook.tsx': hook('app/c15/(.)photo/Hook.tsx', 'Hook15'),
  'app/c15/(.)photo/page.tsx': `import { Hook15 } from './Hook';\nexport default function Page() { return <Hook15 />; }\n`,
  // Next.js refuses an interception route without the route it intercepts.
  'app/c15/photo/page.tsx': `export default function Photo() { return <p>photo</p>; }\n`,
  'app/c15/page.tsx': `import Link from 'next/link';\nexport default function Page() { return <Link href="/c15/photo">photo</Link>; }\n`,
}, 'on a client navigation from /c15 to /c15/photo');
add('c16', 'template.tsx', 'error', ['app/c16/template.tsx:5'], {
  'app/c16/template.tsx': direct('app/c16/template.tsx', 'Template'),
  'app/c16/page.tsx': `export default function Page() { return <p>c16</p>; }\n`,
});
add('c17', 'default.tsx of a slot', 'error', ['app/c17/@slot/default.tsx:5'], {
  'app/c17/@slot/default.tsx': direct('app/c17/@slot/default.tsx', 'Default'),
  'app/c17/page.tsx': `export default function Page() { return <p>c17</p>; }\n`,
});
add('c18', 'generateMetadata of a page', 'error', ['app/c18/useTitles.ts:4'], {
  'app/c18/useTitles.ts': useTitles('app/c18/useTitles.ts', 'useTitles18'),
  'app/c18/page.tsx': `import { useTitles18 } from './useTitles';\nexport function generateMetadata() { return { title: useTitles18().join() }; }\nexport default function Page() { return <p>c18</p>; }\n`,
});
add('c19', 'generateStaticParams of a page', 'error', ['app/c19/[id]/useTitles.ts:4'], {
  'app/c19/[id]/useTitles.ts': useTitles('app/c19/[id]/useTitles.ts', 'useTitles19'),
  'app/c19/[id]/page.tsx': `import { useTitles19 } from './useTitles';\nexport function generateStaticParams() { return useTitles19().map((id) => ({ id })); }\nexport default function Page() { return <p>c19</p>; }\n`,
});
add('c20', 'the proxy (middleware)', 'error', ['lib/useTitles20.ts:4'], {
  'lib/useTitles20.ts': useTitles('lib/useTitles20.ts', 'useTitles20'),
  'proxy.ts': `import { useTitles20 } from './lib/useTitles20';\nexport function proxy() { useTitles20(); }\n`,
});
add('c21', 'instrumentation', 'error', ['lib/useTitles21.ts:4'], {
  'lib/useTitles21.ts': useTitles('lib/useTitles21.ts', 'useTitles21'),
  'instrumentation.ts': `import { useTitles21 } from './lib/useTitles21';\nexport function register() { useTitles21(); }\n`,
}, 'when the server starts');
add('c22', 'a route handler', 'error', ['app/c22/useTitles.ts:4'], {
  'app/c22/useTitles.ts': useTitles('app/c22/useTitles.ts', 'useTitles22'),
  'app/c22/route.ts': `import { useTitles22 } from './useTitles';\nexport function GET() { return Response.json(useTitles22()); }\n`,
});
add('c24', 'a page a test file imports', 'error', ['app/c24/page.tsx:5'], {
  'app/c24/page.tsx': direct('app/c24/page.tsx', 'Page24'),
  'app/c24/page.test.tsx': `import Page24 from './page';\nexport const subject = Page24;\n`,
});
add('c25', 'a page another route re-exports', 'error', ['app/c25/page.tsx:5'], {
  'app/c25/page.tsx': direct('app/c25/page.tsx', 'Page25'),
  'app/c25b/page.tsx': `export { default } from '../c25/page';\n`,
});
add('c26', "a page the build directory's type file imports (distDir: 'build')", 'error', ['app/c26/page.tsx:5'], {
  'app/c26/page.tsx': direct('app/c26/page.tsx', 'Page26'),
  '../build/types/app/c26/page.ts': `import * as entry from '../../../../src/app/c26/page.js';\nexport type Check = typeof entry.default;\n`,
});
add('c72', 'a page a story imports', 'error', ['app/c72/page.tsx:5'], {
  'app/c72/page.tsx': direct('app/c72/page.tsx', 'Page72'),
  'stories/c72.stories.tsx': `import Page72 from '../app/c72/page';\nexport default { component: Page72 };\n`,
});
add('c73', 'a page an e2e helper imports', 'error', ['app/c73/page.tsx:5'], {
  'app/c73/page.tsx': direct('app/c73/page.tsx', 'Page73'),
  'e2e/pages.ts': `import Page73 from '../app/c73/page';\nexport const pages = [Page73];\n`,
});
add('c74', 'not-found.tsx', 'error', ['app/c74/not-found.tsx:5'], {
  'app/c74/not-found.tsx': direct('app/c74/not-found.tsx', 'NotFound'),
  'app/c74/page.tsx': `import { notFound } from 'next/navigation';\nexport default function Page() { notFound(); }\n`,
});
add('c75', 'a metadata image: opengraph-image.tsx', 'error', ['app/c75/useTitles.ts:4'], {
  'app/c75/useTitles.ts': useTitles('app/c75/useTitles.ts', 'useTitles75'),
  'app/c75/opengraph-image.tsx': `import { useTitles75 } from './useTitles';\nexport default function Image() { return new Response(useTitles75().join()); }\n`,
  'app/c75/page.tsx': `export default function Page() { return <p>c75</p>; }\n`,
}, 'when /c75/opengraph-image is requested');

// --- re-exports (item 2) -----------------------------------------------------------------------
add('c02', 'the page re-exports its component: export { default } from', 'error', ['app/c02/Impl.tsx:4'], {
  'app/c02/Impl.tsx': hook('app/c02/Impl.tsx', 'Hook02'),
  'app/c02/page.tsx': `export { default } from './Impl';\n`,
});
add('c03', 'a route handler re-exports everything: export * from', 'error', ['app/c03/handlers.ts:4'], {
  'app/c03/handlers.ts': `${imports('app/c03/handlers.ts')}export function GET() {\n  const todos = startQuery(allTodos);\n  return Response.json(todos.map((todo) => todo.text));\n}\n`,
  'app/c03/route.ts': `export * from './handlers';\n`,
});
add('c50', 'export { GET as POST } from', 'error', ['app/c50/write.ts:4'], {
  'app/c50/write.ts': `${imports('app/c50/write.ts')}export function GET() {\n  const todos = startQuery(allTodos);\n  return Response.json(todos.map((todo) => todo.text));\n}\n`,
  'app/c50/route.ts': `export { GET as POST } from './write';\n`,
}, 'on POST');
add('c51', 'export * through two barrels', 'error', ['app/c51/b.ts:4'], {
  'app/c51/b.ts': `${imports('app/c51/b.ts')}export function GET() {\n  const todos = startQuery(allTodos);\n  return Response.json(todos.map((todo) => todo.text));\n}\n`,
  'app/c51/a.ts': `export * from './b';\n`,
  'app/c51/route.ts': `export * from './a';\n`,
});
add('c52', 'export { default } from a barrel that re-exports it', 'error', ['app/c52/Impl.tsx:4'], {
  'app/c52/Impl.tsx': hook('app/c52/Impl.tsx', 'Hook52'),
  'app/c52/barrel.ts': `export { default } from './Impl';\n`,
  'app/c52/page.tsx': `export { default } from './barrel';\n`,
});
add('c53', 'an imported handler exported under another name', 'error', ['app/c53/handlers.ts:4'], {
  'app/c53/handlers.ts': `${imports('app/c53/handlers.ts')}export function handle() {\n  const todos = startQuery(allTodos);\n  return Response.json(todos.map((todo) => todo.text));\n}\n`,
  'app/c53/route.ts': `import { handle } from './handlers';\nexport { handle as GET };\n`,
});

// --- server actions (item 3) -------------------------------------------------------------------
add('c42', "a 'use server' module only a client component imports", 'error', ['app/c42/useTitles.ts:4'], {
  'app/c42/useTitles.ts': useTitles('app/c42/useTitles.ts', 'useTitles42'),
  'app/c42/actions.ts': `'use server';\nimport { useTitles42 } from './useTitles';\nexport async function save() { return useTitles42(); }\n`,
  'app/c42/Button.tsx': `'use client';\nimport { save } from './actions';\nexport function Button() { return <button onClick={() => save()}>save</button>; }\n`,
  'app/c42/page.tsx': `import { Button } from './Button';\nexport default function Page() { return <Button />; }\n`,
}, 'when the action is invoked');
add('c42b', "a 'use server' module with the hook in the action", 'error', ['app/c42b/actions.ts:5'], {
  'app/c42b/actions.ts': `'use server';\n${imports('app/c42b/actions.ts')}export async function save() {\n  return startQuery(allTodos).length;\n}\n`,
  'app/c42b/Button.tsx': `'use client';\nimport { save } from './actions';\nexport function Button() { return <button onClick={() => save()}>save</button>; }\n`,
  'app/c42b/page.tsx': `import { Button } from './Button';\nexport default function Page() { return <Button />; }\n`,
}, 'when the action is invoked');
add('c54', "an action passed as a prop to a client component", 'error', ['app/c54/useTitles.ts:4'], {
  'app/c54/useTitles.ts': useTitles('app/c54/useTitles.ts', 'useTitles54'),
  'app/c54/actions.ts': `'use server';\nimport { useTitles54 } from './useTitles';\nexport async function save() { useTitles54(); }\n`,
  'app/c54/Form.tsx': `'use client';\nexport function Form({ action }: { action: () => Promise<void> }) { return <form action={action}><button>save</button></form>; }\n`,
  'app/c54/page.tsx': `import { save } from './actions';\nimport { Form } from './Form';\nexport default function Page() { return <Form action={save} />; }\n`,
}, 'when the form is submitted');
add('c77', "an inline 'use server' function in a module only a client component imports", 'refused', ['app/c77/useTitles.ts:4'], {
  'app/c77/useTitles.ts': useTitles('app/c77/useTitles.ts', 'useTitles77'),
  'app/c77/save.ts': `import { useTitles77 } from './useTitles';\nexport async function save77() {\n  'use server';\n  return useTitles77();\n}\n`,
  'app/c77/Button.tsx': `'use client';\nimport { save77 } from './save';\nexport function Button() { return <button onClick={() => save77()}>save</button>; }\n`,
  'app/c77/page.tsx': `import { Button } from './Button';\nexport default function Page() { return <Button />; }\n`,
}, "Next.js refuses it: inline 'use server' in a module client components import is a compile error; React runs such a function on the server, so it is reported");

// --- lazy loading (item 4) ---------------------------------------------------------------------
add('c05', 'await import() in an async page', 'error', ['app/c05/Hook.tsx:4'], {
  'app/c05/Hook.tsx': hook('app/c05/Hook.tsx', 'Hook05'),
  'app/c05/page.tsx': `export default async function Page() {\n  const { Hook05 } = await import('./Hook');\n  return <Hook05 />;\n}\n`,
});
add('c06', 'next/dynamic', 'error', ['app/c06/Hook.tsx:4'], {
  'app/c06/Hook.tsx': hook('app/c06/Hook.tsx', 'Hook06'),
  'app/c06/page.tsx': `import dynamic from 'next/dynamic';\nconst Lazy = dynamic(() => import('./Hook'));\nexport default function Page() { return <Lazy />; }\n`,
});
add('c11', 'React.lazy', 'error', ['app/c11/Hook.tsx:4'], {
  'app/c11/Hook.tsx': hook('app/c11/Hook.tsx', 'Hook11'),
  'app/c11/page.tsx': `import { lazy, Suspense } from 'react';\nconst Lazy = lazy(() => import('./Hook'));\nexport default function Page() { return <Suspense><Lazy /></Suspense>; }\n`,
}, 'logged from inside Suspense');
add('c57', 'next/dynamic of a named export: import().then((mod) => mod.Hook)', 'error', ['app/c57/Hook.tsx:4'], {
  'app/c57/Hook.tsx': hook('app/c57/Hook.tsx', 'Hook57'),
  'app/c57/page.tsx': `import dynamic from 'next/dynamic';\nconst Lazy = dynamic(() => import('./Hook').then((mod) => mod.Hook57));\nexport default function Page() { return <Lazy />; }\n`,
});
add('c58', 'a module awaited whole: <mod.Hook />', 'error', ['app/c58/Hook.tsx:4'], {
  'app/c58/Hook.tsx': hook('app/c58/Hook.tsx', 'Hook58'),
  'app/c58/page.tsx': `export default async function Page() {\n  const mod = await import('./Hook');\n  return <mod.Hook58 />;\n}\n`,
});

// --- functions reached as values (item 5) ----------------------------------------------------
add('c07', 'a component passed as a prop, rendered by the component it is passed to', 'error', ['app/c07/Hook.tsx:4'], {
  'app/c07/Hook.tsx': hook('app/c07/Hook.tsx', 'Hook07'),
  'app/c07/Shell.tsx': `import type { ComponentType } from 'react';\nexport function Shell({ slot: Slot }: { slot: ComponentType }) { return <div><Slot /></div>; }\n`,
  'app/c07/page.tsx': `import { Hook07 } from './Hook';\nimport { Shell } from './Shell';\nexport default function Page() { return <Shell slot={Hook07} />; }\n`,
});
add('c09', 'a component of a const object, kept in a variable: const Tab = tabs.a', 'error', ['app/c09/Hook.tsx:4'], {
  'app/c09/Hook.tsx': hook('app/c09/Hook.tsx', 'Hook09'),
  'app/c09/page.tsx': `import { Hook09 } from './Hook';\nconst tabs = { a: Hook09 };\nexport default function Page() { const Tab = tabs.a; return <Tab />; }\n`,
});
add('c09b', 'a component of a const object, rendered as a member: <tabs.a />', 'error', ['app/c09b/Hook.tsx:4'], {
  'app/c09b/Hook.tsx': hook('app/c09b/Hook.tsx', 'Hook09b'),
  'app/c09b/page.tsx': `import { Hook09b } from './Hook';\nconst tabs = { a: Hook09b };\nexport default function Page() { return <tabs.a />; }\n`,
});
add('c10', 'a higher-order component that renders its argument', 'error', ['app/c10/Hook.tsx:4'], {
  'app/c10/Hook.tsx': hook('app/c10/Hook.tsx', 'Hook10'),
  'app/c10/hoc.tsx': `import type { ComponentType } from 'react';\nexport function boxed(Inner: ComponentType) { return function Boxed() { return <div><Inner /></div>; }; }\n`,
  'app/c10/page.tsx': `import { Hook10 } from './Hook';\nimport { boxed } from './hoc';\nconst Wrapped = boxed(Hook10);\nexport default function Page() { return <Wrapped />; }\n`,
});
add('c30', 'createElement(Hook)', 'error', ['app/c30/Hook.tsx:4'], {
  'app/c30/Hook.tsx': hook('app/c30/Hook.tsx', 'Hook30'),
  'app/c30/page.tsx': `import { createElement } from 'react';\nimport { Hook30 } from './Hook';\nexport default function Page() { return createElement(Hook30); }\n`,
});
add('c36', 'a component picked by a condition', 'error', ['app/c36/Hook.tsx:4'], {
  'app/c36/Hook.tsx': hook('app/c36/Hook.tsx', 'Hook36'),
  'app/c36/page.tsx': `import { Hook36 } from './Hook';\nfunction Plain() { return <p>plain</p>; }\nexport default async function Page({ searchParams }: { searchParams: Promise<{ a?: string }> }) {\n  const View = (await searchParams).a ? Hook36 : Plain;\n  return <View />;\n}\n`,
}, 'with ?a=1; without it, the other branch renders');
add('c45', 'a function of a const object, called: helpers.titles()', 'error', ['app/c45/useTitles.ts:4'], {
  'app/c45/useTitles.ts': useTitles('app/c45/useTitles.ts', 'useTitles45'),
  'app/c45/page.tsx': `import { useTitles45 } from './useTitles';\nconst helpers = { titles: () => useTitles45() };\nexport default function Page() { return <p>{helpers.titles().join()}</p>; }\n`,
});
add('c59', 'forwardRef(Hook)', 'error', ['app/c59/Hook.tsx:4'], {
  'app/c59/Hook.tsx': hook('app/c59/Hook.tsx', 'Hook59'),
  'app/c59/page.tsx': `import { forwardRef } from 'react';\nimport { Hook59 } from './Hook';\nconst Ref = forwardRef(Hook59);\nexport default function Page() { return <Ref />; }\n`,
});
add('c60', 'a higher-order function that returns its argument', 'error', ['app/c60/Hook.tsx:4'], {
  'app/c60/Hook.tsx': hook('app/c60/Hook.tsx', 'Hook60'),
  'app/c60/hoc.ts': `export function named<C>(name: string, component: C): C { return component; }\n`,
  'app/c60/page.tsx': `import { Hook60 } from './Hook';\nimport { named } from './hoc';\nconst Titles = named('titles', Hook60);\nexport default function Page() { return <Titles />; }\n`,
});
add('c61', 'memo(Hook) kept in a constant', 'error', ['app/c61/Hook.tsx:4'], {
  'app/c61/Hook.tsx': hook('app/c61/Hook.tsx', 'Hook61'),
  'app/c61/page.tsx': `import { memo } from 'react';\nimport { Hook61 } from './Hook';\nconst Memo = memo(Hook61);\nexport default function Page() { return <Memo />; }\n`,
});
add('c62', 'a component of a const object, picked by a key: tabs[key]', 'error', ['app/c62/Hook.tsx:4'], {
  'app/c62/Hook.tsx': hook('app/c62/Hook.tsx', 'Hook62'),
  'app/c62/page.tsx': `import { Hook62 } from './Hook';\nfunction Plain() { return <p>plain</p>; }\nconst tabs = { a: Hook62, b: Plain };\nexport default async function Page({ searchParams }: { searchParams: Promise<{ tab?: 'a' | 'b' }> }) {\n  const Tab = tabs[(await searchParams).tab ?? 'b'];\n  return <Tab />;\n}\n`,
}, 'with ?tab=a; without it, the other one renders');
add('c63', 'a component passed as a prop, rendered as props.slot', 'error', ['app/c63/Hook.tsx:4'], {
  'app/c63/Hook.tsx': hook('app/c63/Hook.tsx', 'Hook63'),
  'app/c63/Shell.tsx': `import type { ComponentType } from 'react';\nexport function Shell(props: { slot: ComponentType }) { return <div><props.slot /></div>; }\n`,
  'app/c63/page.tsx': `import { Hook63 } from './Hook';\nimport { Shell } from './Shell';\nexport default function Page() { return <Shell slot={Hook63} />; }\n`,
});
add('c64', 'a component handed to a library function that calls it: items.map(Row)', 'error', ['app/c64/Row.tsx:4'], {
  'app/c64/Row.tsx': `${imports('app/c64/Row.tsx')}export function Row(item: string) {\n  const todos = startQuery(allTodos);\n  return <li key={item}>{todos.length}</li>;\n}\n`,
  'app/c64/page.tsx': `import { Row } from './Row';\nexport default function Page() { return <ul>{['a', 'b'].map(Row)}</ul>; }\n`,
});

// --- client-only code, left alone (item 7) ---------------------------------------------------
add('c23', 'a shared module: the server calls its helper, only a client component renders its hook component', 'renders', [], {
  'app/c23/shared.tsx': `${hook('app/c23/shared.tsx', 'Hook23')}export function label() { return 'c23'; }\n`,
  'app/c23/Client.tsx': `'use client';\nimport { Hook23 } from './shared';\nexport function Client() { return <Hook23 />; }\n`,
  'app/c23/page.tsx': `import { Client } from './Client';\nimport { label } from './shared';\nexport default function Page() { return <div>{label()}<Client /></div>; }\n`,
});
add('c23b', 'a shared module rendered by both sides', 'error', ['app/c23b/shared.tsx:4'], {
  'app/c23b/shared.tsx': hook('app/c23b/shared.tsx', 'Hook23b'),
  'app/c23b/Client.tsx': `'use client';\nimport { Hook23b } from './shared';\nexport function Client() { return <Hook23b />; }\n`,
  'app/c23b/page.tsx': `import { Client } from './Client';\nimport { Hook23b } from './shared';\nexport default function Page() { return <div><Hook23b /><Client /></div>; }\n`,
});
add('c38', "a 'use client' barrel", 'renders', [], {
  'app/c38/Hook.tsx': hook('app/c38/Hook.tsx', 'Hook38'),
  'app/c38/client.ts': `'use client';\nexport * from './Hook';\n`,
  'app/c38/page.tsx': `import { Hook38 } from './client';\nexport default function Page() { return <Hook38 />; }\n`,
});
add('c43', 'a type-only import of a module only client components render', 'renders', [], {
  'app/c43/Hook.tsx': `${hook('app/c43/Hook.tsx', 'Hook43')}export type Props43 = { a: string };\n`,
  'app/c43/Client.tsx': `'use client';\nimport { Hook43 } from './Hook';\nexport function Client() { return <Hook43 />; }\n`,
  'app/c43/page.tsx': `import { Client } from './Client';\nimport type { Props43 } from './Hook';\nexport default function Page() { const p: Props43 = { a: 'x' }; return <div>{p.a}<Client /></div>; }\n`,
});
add('c56', "next/dynamic with ssr: false, in a client component", 'renders', [], {
  'app/c56/Hook.tsx': hook('app/c56/Hook.tsx', 'Hook56'),
  'app/c56/Client.tsx': `'use client';\nimport dynamic from 'next/dynamic';\nconst Lazy = dynamic(() => import('./Hook'), { ssr: false });\nexport function Client() { return <Lazy />; }\n`,
  'app/c56/page.tsx': `import { Client } from './Client';\nexport default function Page() { return <Client />; }\n`,
});
add('c65', 'a module only client components import', 'renders', [], {
  'app/c65/Hook.tsx': hook('app/c65/Hook.tsx', 'Hook65'),
  'app/c65/Client.tsx': `'use client';\nimport { Hook65 } from './Hook';\nexport function Client() { return <Hook65 />; }\n`,
  'app/c65/page.tsx': `import { Client } from './Client';\nexport default function Page() { return <Client />; }\n`,
});
add('c66', 'a client component passed as a prop to a server component that renders it', 'renders', [], {
  'app/c66/Hook.tsx': `'use client';\n${hook('app/c66/Hook.tsx', 'Hook66')}`,
  'app/c66/Shell.tsx': `import type { ComponentType } from 'react';\nexport function Shell({ slot: Slot }: { slot: ComponentType }) { return <div><Slot /></div>; }\n`,
  'app/c66/page.tsx': `import { Hook66 } from './Hook';\nimport { Shell } from './Shell';\nexport default function Page() { return <Shell slot={Hook66} />; }\n`,
});
add('c67', 'a test file that imports a page and calls a hook in its own helper', 'never', [], {
  'app/c67/page.tsx': `export default function Page() { return <p>c67</p>; }\n`,
  'app/c67/page.test.tsx': `${imports('app/c67/page.test.tsx')}import Page67 from './page';\nexport function render() { startQuery(allTodos); return Page67(); }\n`,
});
add('c68', 'a page in a private folder (_lib), which is no route', 'never', [], {
  'app/_lib/page.tsx': direct('app/_lib/page.tsx', 'Private'),
});
add('c69', 'a module nothing imports that is no route file', 'never', [], {
  'scripts/seed.ts': useTitles('scripts/seed.ts', 'useSeed'),
});
add('c70', 'a page of the pages router (client components, rendered on the server too)', 'renders', [], {
  'pages/legacy.tsx': direct('pages/legacy.tsx', 'Legacy'),
});
add('c76', "a page that re-exports a 'use client' component", 'renders', [], {
  'app/c76/Client.tsx': `'use client';\n${hook('app/c76/Client.tsx', 'Client76')}`,
  'app/c76/page.tsx': `export { default } from './Client';\n`,
});
add('c78', "a client component handed to createElement and memo by a server component", 'renders', [], {
  'app/c78/Client.tsx': `'use client';\n${hook('app/c78/Client.tsx', 'Client78')}`,
  'app/c78/page.tsx': `import { createElement, memo } from 'react';\nimport { Client78 } from './Client';\nconst Memo = memo(Client78);\nexport default function Page() { return <div>{createElement(Client78)}<Memo /></div>; }\n`,
});
add('c79', "client components picked from a constant object by a server component", 'renders', [], {
  'app/c79/Client.tsx': `'use client';\n${hook('app/c79/Client.tsx', 'Client79')}`,
  'app/c79/page.tsx': `import { Client79 } from './Client';\nfunction Plain() { return <p>plain</p>; }\nconst tabs = { a: Client79, b: Plain };\nexport default async function Page({ searchParams }: { searchParams: Promise<{ tab?: 'a' | 'b' }> }) {\n  const Tab = tabs[(await searchParams).tab ?? 'a'];\n  return <Tab />;\n}\n`,
});
add('c80', "a hook module a server component imports only for a constant", 'renders', [], {
  'app/c80/Hook.tsx': `${hook('app/c80/Hook.tsx', 'Hook80')}export const title80 = 'c80';\n`,
  'app/c80/Client.tsx': `'use client';\nimport { Hook80 } from './Hook';\nexport function Client() { return <Hook80 />; }\n`,
  'app/c80/page.tsx': `import { Client } from './Client';\nimport { title80 } from './Hook';\nexport default function Page() { return <div><h1>{title80}</h1><Client /></div>; }\n`,
});
add('c71', "a shared module: the server renders one component, a client component the other", 'error', ['app/c71/shared.tsx:4'], {
  'app/c71/shared.tsx': `${hook('app/c71/shared.tsx', 'Server71')}export function Browser71() {\n  return <p>{startQuery(allTodos).length}</p>;\n}\n`,
  'app/c71/Client.tsx': `'use client';\nimport { Browser71 } from './shared';\nexport function Client() { return <Browser71 />; }\n`,
  'app/c71/page.tsx': `import { Client } from './Client';\nimport { Server71 } from './shared';\nexport default function Page() { return <div><Server71 /><Client /></div>; }\n`,
});

export { shapes };

/** What every shape fetches, added to the fixture's definitions. */
export const QUERIES = `export const allTodos = defineQuery((query) => query.todos({}));\n`;

/** The Next.js config of the project the shapes are written into: c26's type file is in `build`. */
export const NEXT_CONFIG = `export default { distDir: 'build' };\n`;

/** What the fixture's `react` stand-ins need besides `use`, and `next/*`: declared so the shapes type-check. */
export const DECLARATIONS = `declare module 'react' {
  export type ReactNode = unknown;
  export type ComponentType<P = {}> = (props: P) => unknown;
  export function memo<C>(component: C): C;
  export function forwardRef<C>(component: C): C;
  export function lazy<C>(load: () => Promise<{ default: C }>): C;
  export function createElement(type: unknown, props?: unknown): JSX.Element;
  export function Suspense(props: { children?: unknown }): JSX.Element;
}
declare module 'next/dynamic' {
  export default function dynamic<C>(load: () => Promise<C | { default: C }>, options?: { ssr?: boolean }): C;
}
declare module 'next/navigation' {
  export function notFound(): never;
}
declare const Response: { json(value: unknown): unknown; new (body: string): unknown };
`;
