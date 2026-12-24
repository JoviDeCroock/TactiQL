/**
 * The fixture routes of `<Later>` (under src/app/e2e, see `../fixtures.ts`): a response in parts,
 * whose comments the example server holds or fails on request. A server component's fetch, a
 * client component's with and without the server's preload, and the same page under loading.tsx,
 * with server actions, after(), redirect() and notFound(), a throw, the edge runtime, and under
 * Cache Components' caches.
 */
export const LATER_ROUTES: Record<string, string> = {
  // <Later> (a response in parts, @defer): the example server holds the comments on PATCH /graphql?hold.
  'later/queries.ts': `import { defineQuery } from '../../../graphql';

/** One todo; what the page and its components read of it, the comments in a part (<Later>). */
export const laterTodo = defineQuery((query, id: string) => query.todo({ id }));

/** The same for a client component's page: a definition of its own, so the operations differ. */
export const laterLive = defineQuery((query, id: string) => query.todo({ id }));

/** The todo with its comments, awaited inside <Suspense>: a page that streams without <Later>. */
export const slowTodo = defineQuery((query, id: string) => query.todo({ id }));

/** The todo of the page with server actions: its part reads the status an action changes. */
export const laterActed = defineQuery((query, id: string) => query.todo({ id }));
`,
  'later/Comments.tsx': `import type { Todo } from '../../../graphql';

/** The slow part: the todo's comments (the example server holds them on PATCH /graphql?hold). */
export function Comments({ todo, name }: { todo: Todo; name: string }) {
  return <ul id={name}>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}
`,
  'later/server/page.tsx': `import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo } from '../queries';

export const dynamic = 'force-dynamic';

export default async function LaterServerPage() {
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </main>
  );
}
`,
  'later/Live.tsx': `'use client';
import { Later, startQuery } from '../../../graphql';
import { Comments } from './Comments';
import { laterLive } from './queries';

/** A client component's query whose comments come in a part. */
export function Live({ id, name }: { id: string; name: string }) {
  const todo = startQuery(laterLive, id);
  if (!todo) return null;
  return (
    <section>
      <h1 id={\`\${name}-title\`}>{todo.text}</h1>
      <Later pending={<p id={\`\${name}-pending\`}>Loading comments…</p>} fallback={<p id={\`\${name}-failed\`}>Could not load the comments.</p>}>
        <Comments todo={todo} name={\`\${name}-comments\`} />
      </Later>
    </section>
  );
}
`,
  // The server preloads the client component's query: <Hydrate> sends its result, in the HTML and in a navigation's payload.
  'later/client/page.tsx': `import { Suspense } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { Live } from '../Live';
import { laterLive } from '../queries';

export const dynamic = 'force-dynamic';

export default function LaterClientPage() {
  const api = getApi();
  void api.preload(laterLive, 't1');
  return (
    <main>
      <p id="shell">Shell</p>
      <Suspense fallback={<p id="client-loading">Loading</p>}>
        <Hydrate api={api} url="/graphql"><Live id="t1" name="client" /></Hydrate>
      </Suspense>
    </main>
  );
}
`,
  // Without a preload: the HTML pass asks for the client component, and the browser on a navigation.
  'later/browser/page.tsx': `import { Suspense } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { Live } from '../Live';

export const dynamic = 'force-dynamic';

export default function LaterBrowserPage() {
  return (
    <main>
      <p id="shell">Shell</p>
      <Suspense fallback={<p id="browser-loading">Loading</p>}>
        <Hydrate api={getApi()} url="/graphql"><Live id="t1" name="browser" /></Hydrate>
      </Suspense>
    </main>
  );
}
`,
  // A page that streams today (<Suspense> around a held fetch): the harness of the streamed <Later> tests (streamedLoad).
  'later/suspended/page.tsx': `import { Suspense } from 'react';
import { getApi } from '../../../../api';
import { Comments } from '../Comments';
import { slowTodo } from '../queries';

export const dynamic = 'force-dynamic';

async function Slow() {
  const todo = await getApi().fetch(slowTodo, 't1');
  return todo && <Comments todo={todo} name="slow-comments" />;
}

export default function LaterSuspended() {
  return <main><p id="shell">Shell</p><Suspense fallback={<p id="slow-loading">Loading</p>}><Slow /></Suspense></main>;
}
`,
  // QA13: the reader of a streamed <Later> gone and back, and router.refresh(), before its part came.
  'later/Window.tsx': `'use client';
import { Suspense, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Live } from './Live';

/** The reader of the query, which a button takes away and puts back; another refreshes the route. */
export function Window() {
  const [shown, setShown] = useState(true);
  const router = useRouter();
  return (
    <>
      <button id="toggle" onClick={() => setShown(!shown)}>toggle</button>
      <button id="refresh" onClick={() => router.refresh()}>refresh</button>
      {shown ? <Suspense fallback={<p id="window-loading">Loading</p>}><Live id="t1" name="window" /></Suspense> : <p id="hidden">hidden</p>}
    </>
  );
}
`,
  'later/window-client/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { Window } from '../Window';
import { laterLive } from '../queries';

export const dynamic = 'force-dynamic';

export default function LaterWindowClientPage() {
  const api = getApi();
  void api.preload(laterLive, 't1');
  return <main><p id="shell">Shell</p><Hydrate api={api} url="/graphql"><Window /></Hydrate></main>;
}
`,
  'later/window-browser/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { Window } from '../Window';

export const dynamic = 'force-dynamic';

export default function LaterWindowBrowserPage() {
  return <main><p id="shell">Shell</p><Hydrate api={getApi()} url="/graphql"><Window /></Hydrate></main>;
}
`,
  // The start of the <Later> pages' navigations: links without a prefetch, and full prefetches on click.
  // A server component that throws once the first part was sent; redirect() and notFound(); the edge runtime.
  'later/throws/page.tsx': `import { Suspense } from 'react';
import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo, slowTodo } from '../queries';

export const dynamic = 'force-dynamic';

/** Throws once the comments came (the example server holds them): after the page's first part was sent. */
async function Throws() {
  const todo = await getApi().fetch(slowTodo, 't1');
  if (todo) throw new Error(\`\${todo.text}: the page broke after its first part\`);
  return null;
}

export default async function LaterThrowsPage() {
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="throws-title">{todo.text}</h1>
      <Later pending={<p id="throws-pending">Loading comments…</p>} fallback={<p id="throws-failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="throws-comments" />
      </Later>
      <Suspense fallback={<p id="throws-loading">Loading</p>}><Throws /></Suspense>
    </main>
  );
}
`,
  'later/throws/error.tsx': `'use client';

export default function Broke() {
  return <p id="throws-error">The page broke</p>;
}
`,
  'later/gone/page.tsx': `import { notFound, redirect } from 'next/navigation';
import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo } from '../queries';

export const dynamic = 'force-dynamic';

/** Leaves (redirect() or notFound(), from ?how) before its query or once its first part came (?when). */
export default async function LaterGonePage({ searchParams }: { searchParams: Promise<{ how?: string; when?: string }> }) {
  const { how, when } = await searchParams;
  const leave = () => (how === 'redirect' ? redirect('/e2e/later/start') : notFound());
  if (when === 'before') leave();
  const todo = await getApi().fetch(laterTodo, 't1');
  if (when === 'after') leave();
  if (!todo) return null;
  return (
    <main>
      <h1 id="gone-title">{todo.text}</h1>
      <Later pending={<p id="gone-pending">Loading comments…</p>} fallback={<p id="gone-failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="gone-comments" />
      </Later>
    </main>
  );
}
`,
  'later/after/page.tsx': `import { after } from 'next/server';
import { getApi } from '../../../../api';
import { todoById } from '../../../../queries';

export const dynamic = 'force-dynamic';

/** In after(), once the response ended: reads the todo, then toggles it, which only the query's complete answer allows. */
async function toggleRead() {
  const todo = await getApi().fetch(todoById, 't2');
  if (todo) await getApi().mutation.toggleTodo({ id: todo.id });
}

export default function LaterAfterPage() {
  after(toggleRead);
  return <h1 id="after-title">after</h1>;
}
`,
  'later/edge/page.tsx': `import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo } from '../queries';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

/** The server component's <Later> page on the edge runtime. */
export default async function LaterEdgePage() {
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="edge-title">{todo.text}</h1>
      <Later pending={<p id="edge-pending">Loading comments…</p>} fallback={<p id="edge-failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="edge-comments" />
      </Later>
    </main>
  );
}
`,
  'later/start/page.tsx': `import Link from 'next/link';
import { Prefetch } from '../Prefetch';

export default function LaterStart() {
  return (
    <main>
      <Link id="to-later-server" href="/e2e/later/server" prefetch={false}>server</Link>
      <Link id="to-later-client" href="/e2e/later/client" prefetch={false}>client</Link>
      <Link id="to-later-browser" href="/e2e/later/browser" prefetch={false}>browser</Link>
      <Link id="to-later-loading" href="/e2e/later/loading" prefetch={false}>loading</Link>
      <Link id="to-later-action" href="/e2e/later/action" prefetch={false}>action</Link>
      <Link id="to-later-edge" href="/e2e/later/edge" prefetch={false}>edge</Link>
      <Prefetch id="prefetch-later-server" href="/e2e/later/server" />
      <Prefetch id="prefetch-later-client" href="/e2e/later/client" />
    </main>
  );
}
`,
  'later/Prefetch.tsx': `'use client';
import { useRouter } from 'next/navigation';

/** A full prefetch of a route on click (what <Link prefetch> does once the link is in view). */
export function Prefetch({ id, href }: { id: string; href: string }) {
  const router = useRouter();
  return <button id={id} onClick={() => router.prefetch(href, { kind: 'full' })}>Prefetch</button>;
}
`,
  'later/loading/loading.tsx': `export default function Loading() {
  return <p id="route-loading">Loading the route</p>;
}
`,
  'later/loading/page.tsx': `import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { Comments } from '../Comments';
import { laterTodo } from '../queries';

export const dynamic = 'force-dynamic';

/** A <Later> under the route's loading.tsx. */
export default async function LaterLoadingPage() {
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="loading-title">{todo.text}</h1>
      <Later pending={<p id="loading-pending">Loading comments…</p>} fallback={<p id="loading-failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="loading-comments" />
      </Later>
    </main>
  );
}
`,
  'later/action/actions.ts': `'use server';
import { revalidatePath, revalidateTag, updateTag } from 'next/cache';
import { getApi } from '../../../../api';

/** The page renders again; nothing it reads changed. */
export async function refreshLater() {
  revalidatePath('/e2e/later/action');
}

/** What the page's part reads changes (the todo's status), then the page renders again. */
export async function toggleLater() {
  await getApi().mutation.toggleTodo({ id: 't1' });
  revalidatePath('/e2e/later/action');
}

/** A tag revalidated instead of the path: stale while it revalidates (a profile), which Next.js renders nothing again for. */
export async function retagLater() {
  revalidateTag('later-action', 'max');
}

/** A tag expired at once (an action's read-your-writes): the page renders again. */
export async function updateLater() {
  updateTag('later-action');
}
`,
  'later/action/Act.tsx': `'use client';
import { useState, useTransition } from 'react';
import { refreshLater, retagLater, toggleLater, updateLater } from './actions';

export function Act() {
  const [acting, start] = useTransition();
  // How many of the tag actions answered: one Next.js renders nothing again for shows no other change.
  const [tagged, setTagged] = useState(0);
  const tag = (action: () => Promise<void>) => start(async () => {
    await action();
    setTagged((count) => count + 1);
  });
  return (
    <p>
      <button id="refresh-action" onClick={() => start(() => refreshLater())}>Refresh</button>
      <button id="toggle-action" onClick={() => start(() => toggleLater())}>Toggle</button>
      <button id="retag-action" onClick={() => tag(retagLater)}>Revalidate the tag</button>
      <button id="update-action" onClick={() => tag(updateLater)}>Update the tag</button>
      <span id="tagged">{tagged}</span>
      <span id="acting">{acting ? 'acting' : 'idle'}</span>
    </p>
  );
}
`,
  'later/action/Acted.tsx': `import type { Todo } from '../../../../graphql';
import { Comments } from '../Comments';
import { toggleLater } from './actions';

/** The part: the todo's status (which an action changes), its comments, and a form whose action changes the status. */
export function Acted({ todo }: { todo: Todo }) {
  return (
    <>
      <p id="action-status">{todo.status}</p>
      <Comments todo={todo} name="action-comments" />
      <form action={toggleLater}><button id="part-toggle" type="submit">Toggle from the part</button></form>
    </>
  );
}
`,
  'later/action/page.tsx': `import { getApi } from '../../../../api';
import { Later } from '../../../../graphql';
import { laterActed } from '../queries';
import { Act } from './Act';
import { Acted } from './Acted';

export const dynamic = 'force-dynamic';

/** A <Later> whose part reads the todo's status, which a server action of the page changes. */
export default async function LaterActionPage() {
  const todo = await getApi().fetch(laterActed, 't1');
  if (!todo) return null;
  return (
    <main>
      <h1 id="action-title">{todo.text}</h1>
      <Act />
      <Later pending={<p id="action-pending">Loading comments…</p>} fallback={<p id="action-failed">Could not load the comments.</p>}>
        <Acted todo={todo} />
      </Later>
    </main>
  );
}
`,
  'later-cached/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { connection } from 'next/server';
import { getApi } from '../../../api';
import { Later } from '../../../graphql';
import { Comments } from '../later/Comments';
import { laterTodo } from '../later/queries';

async function Cached({ id }: { id: string }) {
  'use cache';
  cacheLife('hours');
  const todo = await getApi().fetch(laterTodo, id);
  if (!todo) return null;
  return (
    <>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </>
  );
}

/** After connection(): the cache fills at a request, not at the build (no GraphQL server listens then). */
async function Dynamic() {
  await connection();
  return <Cached id="t1" />;
}

export default function LaterCached() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Dynamic /></Suspense></main>;
}
`,
  // <Later> under a shared 'use cache' that fills at the build (a prerender): no GraphQL server
  // listens then, so the api answers in the process, in parts as the example's server does. A
  // build with TACTIQL_E2E_LATER_PART_FAILS=1 has the comments fail (the part's field errors).
  'later-built/page.cc.tsx': `import { cacheLife } from 'next/cache';
import { connect, Later } from '../../../graphql';
import { execute, respond } from '../../../server/todos';
import { Comments } from '../later/Comments';
import { laterTodo } from '../later/queries';

const builtApi = connect({
  url: 'http://in-process.invalid/graphql',
  preferGetMethod: false,
  fetch: async (_url, init) =>
    respond(await execute(JSON.parse(String(init?.body)), process.env.TACTIQL_E2E_LATER_PART_FAILS === '1' ? 'Bearer comments-down' : \`Bearer \${process.env.API_TOKEN ?? 'server-token'}\`)),
  shared: true,
});

async function Cached({ id }: { id: string }) {
  'use cache';
  cacheLife('hours');
  const todo = await builtApi.fetch(laterTodo, id);
  if (!todo) return null;
  return (
    <>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </>
  );
}

export default function LaterBuilt() {
  return <main><Cached id="t4" /></main>;
}
`,
  // The same at a request (after connection()), on the example's server, whose comments a test
  // fails (PATCH /graphql?fail); an error boundary of the app's own.
  'later-cached-fails/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { connection } from 'next/server';
import { getApi } from '../../../api';
import { Later } from '../../../graphql';
import { Comments } from '../later/Comments';
import { laterTodo } from '../later/queries';

async function Cached({ id }: { id: string }) {
  'use cache';
  cacheLife('hours');
  const todo = await getApi().fetch(laterTodo, id);
  if (!todo) return null;
  return (
    <>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </>
  );
}

async function Dynamic() {
  await connection();
  return <Cached id="t3" />;
}

export default function LaterCachedFails() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Dynamic /></Suspense></main>;
}
`,
  'later-cached-fails/error.cc.tsx': `'use client';

export default function LaterCachedFailsError({ reset }: { error: Error; reset: () => void }) {
  return <p id="cached-error">Something went wrong. <button id="cached-retry" onClick={reset}>Try again</button></p>;
}
`,
  'later-private/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { getApi } from '../../../api';
import { Later } from '../../../graphql';
import { Comments } from '../later/Comments';
import { laterTodo } from '../later/queries';

export const prefetch = 'partial';

async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const todo = await getApi().fetch(laterTodo, 't1');
  if (!todo) return null;
  return (
    <>
      <h1 id="title">{todo.text}</h1>
      <Later pending={<p id="pending">Loading comments…</p>} fallback={<p id="failed">Could not load the comments.</p>}>
        <Comments todo={todo} name="comments" />
      </Later>
    </>
  );
}

export default function LaterPrivate() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Private /></Suspense></main>;
}
`,
};
