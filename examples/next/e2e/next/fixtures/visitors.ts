/**
 * The fixture routes of visitors (under src/app/e2e, see `../fixtures.ts`): two users at once, a
 * shared api, a signed-in member (a cookie) and their actions, a browser session that switches
 * accounts, the kinds of render (a prerender, a cache, a request), and the Cache Components pages
 * that render a visitor's hole, private cache or runtime prefetch.
 */
export const VISITOR_ROUTES: Record<string, string> = {
  // Data that depends on who asks: the api sends the request's user as its credentials.
  'private/viewer.ts': `import { defineQuery } from '../../../graphql';

export const me = defineQuery((query) => query.viewer);
`,
  'private/Me.tsx': `'use client';
import { startQuery } from '../../../graphql';
import { me } from './viewer';

export function Me() {
  return <p id="live">{startQuery(me).name}</p>;
}
`,
  'private/page.tsx': `import { cache } from 'react';
import { headers } from 'next/headers';
import { Hydrate } from '@tactiql/runtime/react';
import { connect } from '../../../graphql';
import { Me } from './Me';
import { me } from './viewer';

export const dynamic = 'force-dynamic';

const apiFor = cache((user: string) =>
  connect({
    url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
    preferGetMethod: false,
    fetchOptions: { headers: { authorization: \`Bearer user:\${user}\` } },
  }),
);

export default async function PrivatePage() {
  const api = apiFor((await headers()).get('x-user') ?? 'nobody');
  const viewer = await api.fetch(me);
  return <Hydrate api={api} url="/graphql"><p id="server">{viewer.name}</p><Me /></Hydrate>;
}
`,
  // One api for every request, on purpose (its options are the same for everyone): what tells two
  // visitors apart is a variable, the todo each asks for (a visitor's token, in an app). Alice's
  // <Hydrate> renders after Bob's, which took what her request had fetched before it was fixed.
  'shared-variable/Todo.tsx': `'use client';
import { startQuery } from '../../../graphql';
import { todoById } from '../../../queries';

export function SharedTodo({ id }: { id: string }) {
  return <p id="live">{startQuery(todoById, id)?.text}</p>;
}
`,
  'shared-variable/page.tsx': `import { headers } from 'next/headers';
import { Hydrate } from '@tactiql/runtime/react';
import { connect } from '../../../graphql';
import { todoById } from '../../../queries';
import { SharedTodo } from './Todo';

export const dynamic = 'force-dynamic';

const shared = connect({ url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`, preferGetMethod: false, shared: true });

export default async function SharedVariablePage() {
  const user = (await headers()).get('x-user');
  const id = user === 'alice' ? 't1' : 't2';
  const todo = await shared.fetch(todoById, id);
  if (user === 'alice') await new Promise((resolve) => setTimeout(resolve, 400));
  return <Hydrate api={shared} url="/graphql"><p id="server">{todo?.text}</p><SharedTodo id={id} /></Hydrate>;
}
`,
  // The same in a shared 'use cache' component (Cache Components builds), the variable its
  // argument: Alice and Carol ask for t1, anyone else for t2. Alice's entry renders after Bob's.
  'shared-cached/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { headers } from 'next/headers';
import { Hydrate } from '@tactiql/runtime/react';
import { connect } from '../../../graphql';
import { todoById } from '../../../queries';
import { SharedTodo } from '../shared-variable/Todo';

const shared = connect({ url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`, preferGetMethod: false, shared: true });

async function Cached({ id }: { id: string }) {
  'use cache';
  cacheLife('hours');
  const todo = await shared.fetch(todoById, id);
  if (id === 't1') await new Promise((resolve) => setTimeout(resolve, 400));
  return <Hydrate api={shared} url="/graphql"><p id="server">{todo?.text}</p><SharedTodo id={id} /></Hydrate>;
}

async function Visitor() {
  const user = (await headers()).get('x-user');
  return <Cached id={user === 'alice' || user === 'carol' ? 't1' : 't2'} />;
}

export default function SharedCachedPage() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Visitor /></Suspense></main>;
}
`,
  // A signed-in app: the api is the visitor's (their token from a cookie), and a client
  // component's query, which no server component fetched, is sent by the server's HTML pass.
  // With clientComponentsAsVisitor it goes out as the visitor; without, anonymously, and the
  // API refuses it.
  'member/api.ts': `import { cache } from 'react';
import { cookies } from 'next/headers';
import { connect } from '../../../graphql';

export const getMemberApi = cache(async (asVisitor: boolean) => {
  const member = (await cookies()).get('member')?.value;
  return connect({
    url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
    preferGetMethod: false,
    fetchOptions: { headers: member ? { authorization: \`Bearer user:\${member}\` } : {} },
    clientComponentsAsVisitor: asVisitor,
  });
});
`,
  'member/Member.tsx': `'use client';
import { useSyncExternalStore } from 'react';
import { QueryBoundary, startQuery } from '../../../graphql';
import { me } from '../private/viewer';

export function Member() {
  return <p id="member">{startQuery(me).name}</p>;
}

const subscribe = () => () => {};

/** On a page that is the same for everyone: rendered by the browser only, which asks with its own cookie. */
export function MemberInBrowser() {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  if (!hydrated) return <p id="member-browser" />;
  return <QueryBoundary pending={<p id="member-browser" />} fallback={<p id="member-browser">Not signed in</p>}><MemberName /></QueryBoundary>;
}

function MemberName() {
  return <p id="member-browser">{startQuery(me).name}</p>;
}
`,
  'member/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { Account } from './Account';
import { getMemberApi } from './api';
import { Member } from './Member';

export default async function MemberPage() {
  return (
    <Hydrate api={await getMemberApi(true)} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
      <Account />
    </Hydrate>
  );
}
`,
  // Server actions as the member: a mutation with the api of the action's request, and signing out.
  'member/actions.ts': `'use server';
import { cookies } from 'next/headers';
import { getMemberApi } from './api';

export async function addAsMember(text: string) {
  const api = await getMemberApi(false);
  const todo = await api.mutation.addTodo({ text });
  await api.mutation.deleteTodo({ id: todo.id });
  return todo.author.name;
}

export async function signOut() {
  (await cookies()).delete('member');
}
`,
  // Signing out: the cookie goes on the server, then a full page load (the tab's client starts empty).
  'member/Account.tsx': `'use client';
import { useState } from 'react';
import { addAsMember, signOut } from './actions';

export function Account() {
  const [author, setAuthor] = useState('');
  return (
    <>
      <button id="add" onClick={async () => setAuthor(await addAsMember('Member note'))}>{author || 'add'}</button>
      <button id="sign-out" onClick={async () => { await signOut(); window.location.assign('/e2e/member'); }}>Sign out</button>
    </>
  );
}
`,
  'member/anonymous/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../../graphql';
import { getMemberApi } from '../api';
import { Member } from '../Member';

export default async function AnonymousPage() {
  return (
    <Hydrate api={await getMemberApi(false)} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}
`,
  // A route Next prerenders (on its first request, then served from its cache to everyone)
  // under an api with the server's own token, wrongly flagged as the visitor's: refused.
  'member-static/[id]/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { connect, QueryBoundary } from '../../../../graphql';
import { todoById } from '../../../../queries';
import { Member, MemberInBrowser } from '../../member/Member';

export const revalidate = 60;
export const generateStaticParams = () => [];

const service = connect({
  url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
  preferGetMethod: false,
  fetchOptions: { headers: { authorization: \`Bearer \${process.env.API_TOKEN ?? 'server-token'}\` } },
  clientComponentsAsVisitor: true,
});

export default async function MemberStaticPage({ params }: { params: Promise<{ id: string }> }) {
  const todo = await service.fetch(todoById, (await params).id);
  return (
    <Hydrate api={service} url="/graphql">
      <p id="server">{todo?.status}</p>
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
      <MemberInBrowser />
    </Hydrate>
  );
}
`,
  // Prerendered by next build, when no GraphQL server listens: the schema answers in this process.
  // One api for the build, made once on purpose (shared: true, no TACTIQL1186).
  'built/page.tsx': `import { connect } from '../../../graphql';
import { todoById } from '../../../queries';
import { execute } from '../../../server/todos';

const buildApi = connect({
  url: 'http://in-process.invalid/graphql',
  preferGetMethod: false,
  fetch: async (_url, init) => Response.json(await execute(JSON.parse(String(init?.body)), \`Bearer \${process.env.API_TOKEN ?? 'server-token'}\`)),
  shared: true,
});

export default async function BuiltPage() {
  const todo = await buildApi.fetch(todoById, 't5');
  return <p id="server">{todo?.text}</p>;
}
`,
  // How many visitors' options the process holds for an HTML pass: none once responses ended.
  // All three at once: the visitor's api per request with clientComponentsAsVisitor, client
  // components under <Hydrate>, and a browser session that switches accounts with
  // connect(signal) while the page is open (a Provider above <Hydrate>, in a client layout).
  'combo/session.ts': `'use client';
import { computed, signal } from '@preact/signals-core';
import { connect } from '@tactiql/runtime/signals';

const fromCookie = () => (typeof document === 'undefined' ? null : /(?:^|;\\s*)member=(\\w+)/.exec(document.cookie)?.[1] ?? null);

/** Who is signed in, in this tab. Set in the browser only: on a server a module's signal is every visitor's. */
export const member = signal<string | null>(fromCookie());
/** After a sign-out, until the next sign-in. */
export const signedOut = signal(false);
/** A client per member, made by connect(options) so that <Hydrate> can restore into it. */
export const session = computed(() =>
  member.value
    ? connect({ url: '/graphql', preferGetMethod: false, fetchOptions: { headers: { authorization: \`Bearer user:\${member.value}\` } } }).client
    : null,
);
export const api = connect(session);
`,
  'combo/SessionProvider.tsx': `'use client';
import { useSyncExternalStore, type ReactNode } from 'react';
import { Provider } from '@tactiql/runtime/react';
import { session, signedOut } from './session';
import { SignIn } from './Switch';

const subscribe = (changed: () => void) => {
  const stops = [session.subscribe(changed), signedOut.subscribe(changed)];
  return () => stops.forEach((stop) => stop());
};
const now = () => ({ client: session.value, out: signedOut.value });
let last = now();
const snapshot = () => {
  const next = now();
  if (next.client !== last.client || next.out !== last.out) last = next;
  return last;
};

/** The session's client above <Hydrate>, from the browser's first render (a Provider has no DOM: hydration matches). */
export function SessionProvider({ children }: { children: ReactNode }) {
  const { client, out } = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (out) return <><p id="signed-out">Signed out</p><SignIn /></>;
  return client ? <Provider value={client}>{children}</Provider> : children;
}
`,
  'combo/layout.tsx': `import type { ReactNode } from 'react';
import { SessionProvider } from './SessionProvider';

export default function ComboLayout({ children }: { children: ReactNode }) {
  return <SessionProvider>{children}</SessionProvider>;
}
`,
  'combo/Switch.tsx': `'use client';
import { member, signedOut } from './session';

export function Switch() {
  return <button id="sign-out" onClick={() => { document.cookie = 'member=; path=/; max-age=0'; signedOut.value = true; member.value = null; }}>Sign out</button>;
}

export function SignIn() {
  return <button id="sign-in" onClick={() => { document.cookie = 'member=bob; path=/'; member.value = 'bob'; signedOut.value = false; }}>Sign in as bob</button>;
}
`,
  'combo/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';
import { Switch } from './Switch';

export default async function ComboPage() {
  return (
    <Hydrate api={await getMemberApi(true)} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
      <Switch />
    </Hydrate>
  );
}
`,
  // A session the API refused (401): every server fetch as the member goes through one helper, which sends the visitor to sign in.
  'expired/page.tsx': `import { redirect } from 'next/navigation';
import { getMemberApi } from '../member/api';
import { me } from '../private/viewer';

type MemberApi = Awaited<ReturnType<typeof getMemberApi>>;

/** Every server fetch as the member: a session the API refused (401) signs in again. */
async function asMember<T>(run: (api: MemberApi) => Promise<T>): Promise<T> {
  try {
    return await run(await getMemberApi(false));
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 401) redirect('/e2e/member/anonymous');
    throw error;
  }
}

export default async function ExpiredPage() {
  const viewer = await asMember((api) => api.fetch(me));
  return <p id="member">{viewer.name}</p>;
}
`,
  // A server action as the member, then revalidatePath: the page's client components show what it added.
  'member-todos/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { allTodos } from '../../../queries';
import { getMemberApi } from '../member/api';
import { Todos } from './Todos';

export default async function MemberTodos() {
  const api = await getMemberApi(true);
  void api.preload(allTodos);
  return (
    <Hydrate api={api} url="/graphql">
      <Todos />
    </Hydrate>
  );
}
`,
  'member-todos/Todos.tsx': `'use client';
import { useState } from 'react';
import { startQuery } from '../../../graphql';
import { allTodos } from '../../../queries';
import { addKept } from './actions';

export function Todos() {
  const todos = startQuery(allTodos);
  const [added, setAdded] = useState('');
  return (
    <>
      <ul id="todos">{todos.map((todo) => <li key={todo.id}>{todo.text} by {todo.author.name}</li>)}</ul>
      <button id="add-kept" onClick={async () => setAdded(await addKept('Kept by the member'))}>{added || 'add'}</button>
    </>
  );
}
`,
  'member-todos/actions.ts': `'use server';
import { revalidatePath } from 'next/cache';
import { getMemberApi } from '../member/api';

export async function addKept(text: string) {
  const api = await getMemberApi(false);
  const todo = await api.mutation.addTodo({ text });
  revalidatePath('/e2e/member-todos');
  return todo.id;
}
`,
  // The visitor's api in a route handler and in generateMetadata: the same options as in a page.
  'member-route/route.ts': `import { getMemberApi } from '../member/api';
import { me } from '../private/viewer';

export async function GET() {
  const viewer = await (await getMemberApi(false)).fetch(me);
  return Response.json(viewer.name);
}
`,
  'member-meta/page.tsx': `import { getMemberApi } from '../member/api';
import { me } from '../private/viewer';

export async function generateMetadata() {
  const viewer = await (await getMemberApi(false)).fetch(me);
  return { title: \`member:\${viewer.name}\` };
}

export default function MemberMeta() {
  return <p id="meta">meta</p>;
}
`,
  // With Cache Components (the build directories named .next-e2e-cc-*, see \`env\`, where only
  // \`*.cc.tsx\` files are routes): the visitor's api in a dynamic hole of a prerendered shell.
  'member-hole/page.cc.tsx': `import { Suspense } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';

async function Signed() {
  return (
    <Hydrate api={await getMemberApi(true)} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

export default function MemberHole() {
  return <main><h1 id="shell">Shell</h1><Suspense fallback={<p id="hole">Loading</p>}><Signed /></Suspense></main>;
}
`,
  // 'use cache: private' (Cache Components builds): kept for this visitor only, so a flagged
  // api renders there as the visitor.
  'member-private/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';
import { me } from '../private/viewer';

async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const api = await getMemberApi(true);
  const viewer = await api.fetch(me);
  return (
    <Hydrate api={api} url="/graphql">
      <p id="server">{viewer.name}</p>
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

export default function MemberPrivate() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Private /></Suspense></main>;
}
`,
  // A shared 'use cache' around a fetch as the visitor (its token passed in): refused.
  'member-cached/page.cc.tsx': `import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { connect } from '../../../graphql';
import { me } from '../private/viewer';

async function Cached({ member }: { member: string }) {
  'use cache';
  const api = connect({
    url: \`http://localhost:\${process.env.PORT ?? 3000}/graphql\`,
    preferGetMethod: false,
    fetchOptions: { headers: { authorization: \`Bearer user:\${member}\` } },
    clientComponentsAsVisitor: true,
  });
  return <p id="cached">{(await api.fetch(me)).name}</p>;
}

async function Signed() {
  return <Cached member={(await cookies()).get('member')?.value ?? 'nobody'} />;
}

export default function MemberCached() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Signed /></Suspense></main>;
}
`,
  // A runtime prefetch (Cache Components builds): a route of the visitor's flagged api that
  // opts into Partial Prefetching; a prefetch renders what cookies and private caches give.
  'member-prefetched/page.cc.tsx': `import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { cacheLife } from 'next/cache';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { kind } from '../kinds/kind';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';
import { me } from '../private/viewer';

export const prefetch = 'partial';

/** What a runtime prefetch renders: 'use cache: private' (kept for this visitor, at least 30 s for a prefetch). */
async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const api = await getMemberApi(true);
  const viewer = await api.fetch(me);
  return (
    <Hydrate api={api} url="/graphql">
      <p id="server">{viewer.name}</p>
      <p id="cached-kind">{kind()}</p>
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

async function Kind() {
  await cookies();
  return <p id="kind">{kind()}</p>;
}

export default function MemberPrefetched() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Kind /><Private /></Suspense></main>;
}
`,
  // A client component's query in a runtime prefetch (Cache Components builds): the server only
  // preloads it, in 'use cache: private', and <Hydrate> sends its result with the payload.
  'member-client-prefetched/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';
import { me } from '../private/viewer';

export const prefetch = 'partial';

async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const api = await getMemberApi(true);
  void api.preload(me);
  return (
    <Hydrate api={api} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

export default function MemberClientPrefetched() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Private /></Suspense></main>;
}
`,
  // The same without the preload: the client component asks in the browser.
  'member-client-unloaded/page.cc.tsx': `import { Suspense } from 'react';
import { cacheLife } from 'next/cache';
import { Hydrate } from '@tactiql/runtime/react';
import { QueryBoundary } from '../../../graphql';
import { getMemberApi } from '../member/api';
import { Member } from '../member/Member';

export const prefetch = 'partial';

async function Private() {
  'use cache: private';
  cacheLife({ stale: 60 });
  const api = await getMemberApi(true);
  return (
    <Hydrate api={api} url="/graphql">
      <QueryBoundary pending={<p id="pending">Loading</p>} fallback={<p id="anonymous">Not signed in</p>}><Member /></QueryBoundary>
    </Hydrate>
  );
}

export default function MemberClientUnloaded() {
  return <main><Suspense fallback={<p id="hole">Loading</p>}><Private /></Suspense></main>;
}
`,
  'member-client-start/page.cc.tsx': `import Link from 'next/link';

export default function MemberClientStart() {
  return (
    <main>
      <Link id="to-prefetched" href="/e2e/member-client-prefetched">prefetched</Link>
      <Link id="to-unloaded" href="/e2e/member-client-unloaded">unloaded</Link>
    </main>
  );
}
`,
  // Which render tactiql sees (what <Hydrate> refuses a visitor's api in, or files it for), on the installed Next.js.
  'kinds/kind.ts': `import { currentRender } from '@tactiql/runtime/request';

export const kind = (): string => currentRender()?.kind ?? 'none';
`,
  'kinds/static/page.tsx': `import { kind } from '../kind';

export default function StaticKind() {
  return <p id="kind">{kind()}</p>;
}
`,
  'kinds/params/[kind]/page.tsx': `import { kind } from '../../kind';

export const dynamicParams = false;
export const generateStaticParams = () => [{ kind: kind() }];

export default async function ParamsKind({ params }: { params: Promise<{ kind: string }> }) {
  return <p id="kind">{(await params).kind}</p>;
}
`,
  'kinds/cached/page.tsx': `import { cookies } from 'next/headers';
import { unstable_cache } from 'next/cache';
import { kind } from '../kind';

const cachedKind = unstable_cache(async () => kind(), ['tactiql-kind']);

export default async function CachedKind() {
  await cookies();
  return <p id="kind">{await cachedKind()}</p>;
}
`,
  'kinds/route/route.ts': `import { kind } from '../kind';

export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json(kind());
}
`,
  'kinds/meta/page.tsx': `import { cookies } from 'next/headers';
import { kind } from '../kind';

export async function generateMetadata() {
  await cookies();
  return { title: \`kind:\${kind()}\` };
}

export default async function MetaKind() {
  await cookies();
  return <p id="kind">{kind()}</p>;
}
`,
  'kinds/action/actions.ts': `'use server';
import { kind } from '../kind';

export async function actionKind() {
  return kind();
}
`,
  'kinds/action/Ask.tsx': `'use client';
import { useState } from 'react';
import { actionKind } from './actions';

export function Ask() {
  const [said, setSaid] = useState('');
  return <button id="ask" onClick={async () => setSaid(await actionKind())}>{said || 'ask'}</button>;
}
`,
  'kinds/action/page.tsx': `import { Ask } from './Ask';

export default function ActionKind() {
  return <Ask />;
}
`,
  'visitors/route.ts': `export const dynamic = 'force-dynamic';

export function GET() {
  const registry = (globalThis as { [key: symbol]: Map<string, unknown> | undefined })[Symbol.for('tactiql.visitors')];
  return Response.json(registry?.size ?? 0);
}
`,
};
