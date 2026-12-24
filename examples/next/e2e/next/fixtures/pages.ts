/**
 * The fixture routes of pages (under src/app/e2e, see `../fixtures.ts`): server components and
 * client components under `<Hydrate>`, refreshes and navigations, request policies, routes served
 * from the cache, errors, the edge runtime, server actions, one component at two sizes, a list
 * whose rows each ask for more of theirs, and keyed helpers.
 */
export const PAGE_ROUTES: Record<string, string> = {
  'Live.tsx': `'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startQuery } from '../../graphql';
import { allTodos, todoById } from '../../queries';

/** Live data: a definition a server component may have fetched, under its <Hydrate>. */
export function LiveTodo({ id, name }: { id: string; name: string }) {
  return <span id={name}>{startQuery(todoById, id)?.status}</span>;
}

/** A definition without an argument. */
export function LiveCount({ name }: { name: string }) {
  return <span id={name}>{startQuery(allTodos).length}</span>;
}

export function Refresh({ next }: { next: string }) {
  const router = useRouter();
  return <><button id="refresh" onClick={() => router.refresh()}>Refresh</button><Link id="navigate" href={next} prefetch={false}>Next</Link></>;
}
`,
  // A boundary that streams later fetches the same definition and argument again, after it changed.
  'nested/page.tsx': `import { Suspense } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { LiveTodo } from '../Live';

export const dynamic = 'force-dynamic';

async function Later() {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const api = getApi();
  await api.mutation.toggleTodo({ id: 't3' });
  const todo = await api.fetch(todoById, 't3');
  return <Hydrate api={api} url="/graphql"><p id="second-server">{todo?.status}</p><LiveTodo id="t3" name="second-live" /></Hydrate>;
}

export default async function NestedPage() {
  const api = getApi();
  const todo = await api.fetch(todoById, 't3');
  return (
    <Hydrate api={api} url="/graphql">
      <p id="first-server">{todo?.status}</p><LiveTodo id="t3" name="first-live" />
      <Suspense fallback={<p>Later</p>}><Later /></Suspense>
    </Hydrate>
  );
}
`,
  // router.refresh() and a navigation render the server components again.
  'refresh/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { LiveTodo, Refresh } from '../Live';

export const dynamic = 'force-dynamic';

export default async function RefreshPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { view = '1' } = await searchParams;
  const api = getApi();
  const todo = await api.fetch(todoById, 't4');
  return (
    <Hydrate api={api} url="/graphql">
      <p id="view">{view}</p><p id="server">{todo?.status}</p><LiveTodo id="t4" name="live" />
      <Refresh next={\`/e2e/refresh?view=\${Number(view) + 1}\`} />
    </Hydrate>
  );
}
`,
  // An api whose client asks the network first: what <Hydrate> sends is still what renders first.
  'policy/page.tsx': `import { cache } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { connect, QueryBoundary } from '../../../graphql';
import { todoById } from '../../../queries';
import { LiveCount, LiveTodo } from '../Live';
import { allTodos } from '../../../queries';

export const dynamic = 'force-dynamic';

const getApi = cache((requestPolicy: 'network-only' | 'cache-and-network') =>
  connect({
    url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
    preferGetMethod: false,
    requestPolicy,
    fetchOptions: { headers: { authorization: \`Bearer \${process.env.API_TOKEN ?? 'server-token'}\` } },
  }),
);

export default async function PolicyPage({ searchParams }: { searchParams: Promise<{ policy?: string }> }) {
  const { policy } = await searchParams;
  const api = getApi(policy === 'cache-and-network' ? 'cache-and-network' : 'network-only');
  const [todo, todos] = await Promise.all([api.fetch(todoById, 't5'), api.fetch(allTodos)]);
  return (
    <Hydrate api={api} url="/graphql">
      <p id="server">{todo?.status}</p><p id="server-count">{todos.length}</p><LiveCount name="live-count" />
      <LiveTodo id="t5" name="live" />
      <QueryBoundary fallback={<p>Failed</p>}><LiveTodo id="t5" name="bounded" /></QueryBoundary>
    </Hydrate>
  );
}
`,
  // A query only a client component runs: the server's HTML pass fetches it, the browser does not again.
  'client-only/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { QueryBoundary } from '../../../graphql';
import { LiveTodo } from '../Live';

export const dynamic = 'force-dynamic';

export default function ClientOnlyPage() {
  return (
    <Hydrate api={getApi()} url="/graphql">
      <QueryBoundary pending={<p>Loading</p>} fallback={<p>Failed</p>}><LiveTodo id="t2" name="live" /></QueryBoundary>
    </Hydrate>
  );
}
`,
  // Rendered on its first request, then served from Next's cache to everyone, again after a second.
  'static/[id]/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../../api';
import { todoById } from '../../../../queries';
import { LiveTodo } from '../../Live';

export const revalidate = 1;
export const generateStaticParams = () => [];

export default async function StaticPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const api = getApi();
  const todo = await api.fetch(todoById, id);
  return <Hydrate api={api} url="/graphql"><p id="server">{todo?.status}</p><LiveTodo id={id} name="live" /></Hydrate>;
}
`,
  // Preloaded and not awaited: <Hydrate> waits for it, the client component reads it.
  'preload/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { LiveTodo } from '../Live';

export const dynamic = 'force-dynamic';

export default function PreloadPage() {
  const api = getApi();
  void api.preload(todoById, 't2');
  return <Hydrate api={api} url="/graphql"><LiveTodo id="t2" name="live" /></Hydrate>;
}
`,
  // A fetch that fails (the GraphQL server answers an error), under loading.tsx and error.tsx.
  'failing/page.tsx': `import { getApi } from '../../../api';
import { todoById } from '../../../queries';

export const dynamic = 'force-dynamic';

export default async function FailingPage() {
  const todo = await getApi().fetch(todoById, 'boom');
  return <p id="never">{todo?.text}</p>;
}
`,
  'failing/loading.tsx': `export default function Loading() {
  return <p id="loading">Loading</p>;
}
`,
  'failing/error.tsx': `'use client';

export default function Failed({ reset }: { error: Error; reset: () => void }) {
  return <button id="failed" onClick={() => reset()}>Could not load</button>;
}
`,
  // A todo that does not exist: notFound().
  'missing/page.tsx': `import { notFound } from 'next/navigation';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';

export const dynamic = 'force-dynamic';

export default async function MissingPage() {
  const todo = await getApi().fetch(todoById, 'nope');
  if (!todo) notFound();
  return <p>{todo.text}</p>;
}
`,
  // A route handler: a client per request, made where the request is handled.
  'json/route.ts': `import { connect } from '../../../graphql';
import { todoById } from '../../../queries';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const api = connect({ url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`, preferGetMethod: false });
  const todo = await api.fetch(todoById, new URL(request.url).searchParams.get('id') ?? 't1');
  return Response.json({ text: todo?.text ?? null, author: todo?.author.name ?? null });
}
`,
  // The edge runtime.
  'edge/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { LiveTodo } from '../Live';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export default async function EdgePage() {
  const api = getApi();
  const todo = await api.fetch(todoById, 't1');
  return <Hydrate api={api} url="/graphql"><p id="server">{todo?.status}</p><LiveTodo id="t1" name="live" /></Hydrate>;
}
`,
  // A server action that fails: the client component that called it carries on.
  'action/actions.ts': `'use server';
import { getApi } from '../../../api';

export async function toggleMissing() {
  await getApi().mutation.toggleTodo({ id: 'nope' });
}
`,
  'action/Failing.tsx': `'use client';
import { useState } from 'react';
import { useAction } from '../../../graphql';
import { toggleMissing } from './actions';

export function Failing() {
  const [failed, setFailed] = useState(false);
  const [run, running] = useAction(async () => {
    try {
      await toggleMissing();
    } catch {
      setFailed(true);
    }
  });
  return <button id="action" disabled={running} onClick={() => run()}>{failed ? 'failed' : 'ready'}</button>;
}
`,
  'action/page.tsx': `import { Failing } from './Failing';

export default function ActionPage() {
  return <Failing />;
}
`,
  // One client component twice on one user with two sizes: the second reads under keys of its own, passed across the boundary.
  'faces/Face.tsx': `'use client';
import type { User } from '../../../graphql';

export function Face({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size })} width={size} alt={user.name} />;
}
`,
  'faces/page.tsx': `import { getApi } from '../../../api';
import { defineQuery } from '../../../graphql';
import { Face } from './Face';

export const dynamic = 'force-dynamic';

const lead = defineQuery((query) => query.todo({ id: 't1' }));

export default async function FacesPage() {
  const todo = await getApi().fetch(lead);
  return todo && <p id="faces"><Face user={todo.author} size={24} /><Face user={todo.author} size={96} /></p>;
}
`,
  // A promise a server component starts and does not await; a client component waits with use().
  'streamed/Reader.tsx': `'use client';
import { use } from 'react';
import type { Todo } from '../../../graphql';

export function StreamedReader({ todo }: { todo: Promise<Todo | null> }) {
  const value = use(todo);
  return <p id="streamed">{value?.text} by {value?.author.name}</p>;
}
`,
  'streamed/page.tsx': `import { Suspense } from 'react';
import { getApi } from '../../../api';
import { todoById } from '../../../queries';
import { StreamedReader } from './Reader';

export const dynamic = 'force-dynamic';

export default function StreamedPage() {
  const todo = getApi().fetch(todoById, 't2');
  return <Suspense fallback={<p>Loading</p>}><StreamedReader todo={todo} /></Suspense>;
}
`,
  // One module (no 'use client') with a helper the server calls and a component only a client component renders: no TACTIQL1185.
  'mixed/Shared.tsx': `import { startQuery } from '../../../graphql';
import { allTodos } from '../../../queries';

export const label = () => 'Server label';

export function ClientPanel() {
  return <p id="panel">{startQuery(allTodos).length} todos</p>;
}
`,
  'mixed/Island.tsx': `'use client';
import { ClientPanel } from './Shared';

export function Island() {
  return <ClientPanel />;
}
`,
  'mixed/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { Island } from './Island';
import { label } from './Shared';

export const dynamic = 'force-dynamic';

export default function MixedPage() {
  return <Hydrate api={getApi()} url="/graphql"><h1 id="label">{label()}</h1><Island /></Hydrate>;
}
`,
  // startQuery(todo) in a row: a server component's list, each row (a client component) asking for more of its todo.
  'again/queries.ts': `import { defineQuery } from '../../../graphql';

/** A few todos, for rows that each ask for more of theirs (startQuery(todo)). */
export const againTodos = defineQuery((query) => query.todos({ limit: 3 }));
`,
  'again/Row.tsx': `'use client';
import { startQuery, type Todo } from '../../../graphql';

/** A row handed a todo: it asks for more of it, by its key, in a request of its own (the comments: the example server can hold them). */
export function Row({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return <li id={\`row-\${todo.id}\`}>{todo.text} by {more.author.name}: {more.comments({ first: 1 }).map((comment) => comment.body).join()}</li>;
}
`,
  'again/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { Row } from './Row';
import { againTodos } from './queries';

export const dynamic = 'force-dynamic';

export default async function AgainPage() {
  const api = getApi();
  const todos = await api.fetch(againTodos);
  return (
    <Hydrate api={api} url="/graphql">
      <ul id="rows">{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>
    </Hydrate>
  );
}
`,
  'again/start/page.tsx': `import Link from 'next/link';

export default function AgainStart() {
  return <main><Link id="to-again" href="/e2e/again" prefetch={false}>rows</Link></main>;
}
`,
  // A keyed helper (a module without operations): next dev's test adds a route that hands it a key whose field takes arguments.
  'keyed/field.ts': `import type { User } from '../../../graphql';

/** One field of a user, by its name: a module without operations of its own, which its callers' keys decide. */
export function field<K extends keyof User>(user: User, key: K): User[K] {
  return user[key];
}
`,
  'keyed/queries.ts': `import { defineQuery } from '../../../graphql';

export const keyedLead = defineQuery((query) => query.todo({ id: 't1' }));
`,
  'keyed/page.tsx': `import { getApi } from '../../../api';
import { field } from './field';
import { keyedLead } from './queries';

export const dynamic = 'force-dynamic';

export default async function KeyedPage() {
  const todo = await getApi().fetch(keyedLead);
  return todo && <p id="keyed">{field(todo.author, 'name')}</p>;
}
`,
};
