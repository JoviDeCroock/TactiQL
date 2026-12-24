# Signed-in apps

Fetch as the visitor on the server, and make sure no visitor sees another's data. The samples use
[server components](server.md) in Next.js.

On this page:

- [Fetch as the visitor](#fetch-as-the-visitor), and [what each option does](#what-each-option-does)
- [When the API refuses a session](#when-the-api-refuses-a-session) and [signing out](#signing-out)
- [One api for public data](#one-api-for-public-data)
- [Directive values from a cookie](#directive-values-from-a-cookie), such as the visitor's country

## Fetch as the visitor

Use two apis and keep them apart: one made per request from the visitor's session, and one with the
server's own credentials for pages that are the same for everyone.

```ts
// src/visitor-api.ts
import { cache } from 'react';
import { cookies } from 'next/headers';
import { connect } from './graphql';

/** The visitor's: their session becomes the token of every request the server makes for them. */
export const getApi = cache(async () => {
  const jar = await cookies();
  const token = jar.get('session')?.value;
  return connect({
    url: process.env.API_URL!,
    preferGetMethod: false,
    fetchOptions: { headers: token ? { authorization: `Bearer ${token}` } : {} },
    clientComponentsAsVisitor: true,
    // The session's opaque id (random, kept with the session, never the token): the browser's
    // client of this session is made with the same one (`connect({ url, session })`).
    session: jar.get('session-id')?.value,
  });
});

// src/service-api.ts
import { cache } from 'react';
import { connect } from './graphql';

/** The server's own, for pages that are the same for every visitor (no flag, no cookies()). */
export const getServiceApi = cache(() =>
  connect({ url: process.env.API_URL!, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } } }),
);
```

`src/visitor-api.ts` takes the place of `src/api.ts`. Its `getApi` is async: `await getApi()`.
Reading `cookies()` makes the route dynamic.

## What each option does

**`fetchOptions`** holds the visitor's token. It stays on the server. The browser's client gets only
`url`, `preferGetMethod` and `requestPolicy`.

**`clientComponentsAsVisitor: true`** is for queries that only a client component starts. Next.js
renders client components on the server too, and with this flag their queries are sent as the
visitor. Without it they are sent anonymously: what your API refuses shows the `Suspense` fallback,
and the browser asks again.

**`session`** names the session the data belongs to. Use a random id stored with the session, never
the token or anything derived from it. Give the browser's client the same one:
`connect({ url, session })`. Data for one session is then never restored into another. Without it,
data that first arrives after a sign-in or sign-out is not restored, and its readers ask again.

**`preferGetMethod: false`** sends queries as POST. urql otherwise uses GET for short queries, and
their variables end up in the access logs of your server and proxies. Set it if a variable can hold a
token or other private data.

> **Never set `clientComponentsAsVisitor` on an api that uses the server's own token.** What client
> components fetch with it would be rendered into a page every visitor gets. `tactiql check` warns
> when a flagged `connect()` is at the top of a module or reads no `cookies()` or `headers()`
> (TACTIQL1270). It cannot tell whose token you pass.

## What the browser sends

The tab's client calls `url` with the browser's own cookies and nothing else. Your GraphQL route has
to read the session from the cookie as well as from a bearer token. If you use persisted operations,
check the session there too: an operation id is not a credential.

To send other headers from the browser, put your own client in a urql `Provider` above `<Hydrate>`.

## When the API refuses a session

`await api.fetch(...)` rejects with urql's `CombinedError`. Redirect from one helper that all server
fetches go through:

```ts fragment
import type { CombinedError } from '@urql/core';
import { redirect } from 'next/navigation';
import type { Api } from './graphql';
import { me } from './queries'; // defineQuery((query) => query.viewer)
import { getApi } from './visitor-api';

async function asMember<T>(run: (api: Api) => Promise<T>): Promise<T> {
  try {
    return await run(await getApi());
  } catch (error) {
    if ((error as CombinedError).response?.status === 401) redirect('/login');
    throw error;
  }
}
const viewer = await asMember((api) => api.fetch(me));
```

Do not call `redirect()` from a `fetch` option: it has to run outside urql.

## Signing out

Delete the cookie in a server action, then load the page in full with
`window.location.assign('/login')`. Until then, the tab's client still holds the member's data.

If the browser holds its own token, it can switch accounts without a full load. See
[Sign-in and sign-out](signals.md#sign-in-and-sign-out-connectsignal). Set that signal only in the
browser: on the server, a module's signal is shared by all visitors.

## One api for public data

If the data is the same for every visitor, you can share one api on purpose with `shared: true`:

```ts
// src/public-api.ts
import { connect } from './graphql';

export const publicApi = connect({ url: 'http://localhost:4000/graphql', shared: true });
```

Without `shared`, the same code is TACTIQL1186:

```ts error TACTIQL1186
// src/public-api.ts
import { connect } from './graphql';

export const publicApi = connect({ url: 'http://localhost:4000/graphql' });
```

`shared: true` is your promise that the options never vary by visitor. A shared api cannot also have
`clientComponentsAsVisitor`. In development, TactiQL reports some broken promises, such as
`fetchOptions` that change between requests. It cannot see a custom `fetch` that reads the request.

## Directive values from a cookie

If your schema has [operation directives](definitions.md#operation-directives) that depend on the
visitor, such as a country, keep the value in a cookie. The server reads it on each request and the
browser writes it. [`examples/next/e2e/countries`](../../examples/next/e2e/countries) is the full app.

```ts example next/e2e/countries
// src/country.ts
import { cookies } from 'next/headers';
import type { CountryCode } from './graphql';

const COUNTRIES: readonly string[] = ['CA', 'US', 'MX'] satisfies CountryCode[];

/**
 * The visitor's country: their `country` cookie, Canada without one. Reading `cookies()` makes
 * the page that calls it render for each request: never at build time, never from a cache.
 */
export async function visitorCountry(): Promise<CountryCode> {
  const value = (await cookies()).get('country')?.value;
  return value !== undefined && COUNTRIES.includes(value) ? (value as CountryCode) : 'CA';
}
```

This app has its pages in `src/app/`. If yours are in `app/`, put these two files in `app/shop/[id]/` and
add `src/` to their imports: `'../../../src/api'`, `'../../../src/graphql'` and so on.

```tsx example next/e2e/countries
// src/app/shop/[id]/page.tsx
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { visitorCountry } from '../../../country';
import { QueryBoundary } from '../../../graphql';
import { product } from '../../../queries';
import { Shop } from './Shop';

/** A product in the visitor's country: the server's requests and the browser's both send the cookie's. */
export default async function ShopPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const country = await visitorCountry();
  const api = getApi(country);
  void api.preload(product, id);
  return (
    <main>
      <Hydrate api={api} url="/graphql" directives={{ inContext: { country } }}>
        <QueryBoundary pending={<p id="pending">Loading…</p>} fallback={<p role="alert">Could not load this.</p>}>
          <Shop id={id} country={country} />
        </QueryBoundary>
      </Hydrate>
    </main>
  );
}
// src/app/shop/[id]/Shop.tsx
'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useClient } from 'urql';
import { connect, startQuery, type CountryCode } from '../../../graphql';
import { product } from '../../../queries';

const COUNTRIES: readonly CountryCode[] = ['CA', 'US', 'MX'];

/** The product in the visitor's country, a picker that changes it, and a link to the next one. */
export function Shop({ id, country }: { id: string; country: CountryCode }) {
  const api = connect(useClient());
  const [picked, setPicked] = useState(country);
  const found = startQuery(product, id);
  const pick = (next: CountryCode) => {
    // The server's next render reads the cookie (a navigation, a reload)...
    document.cookie = `country=${next}; path=/; max-age=31536000; samesite=lax`;
    // ...and this tab's queries on screen ask again in the new country now.
    api.setDirectives({ inContext: { country: next } });
    setPicked(next);
  };
  return (
    <section>
      <p id="shop-price">{found?.price}</p>
      {COUNTRIES.map((each) => (
        <button key={each} id={`pick-${each}`} aria-pressed={each === picked} onClick={() => pick(each)}>
          {each}
        </button>
      ))}
      <Link id="shop-next" href={`/shop/p${Number(id.slice(1)) + 1}`} prefetch={false}>
        Next
      </Link>
    </section>
  );
}
```

Four things to get right:

- **Make the api per request**, with that visitor's values.
- **Give `<Hydrate directives>` the same values** the server's api was made with. With other values,
  every query asks once more.
- **When the visitor picks another value**, write the cookie and call `api.setDirectives()`. Queries
  on screen ask again. Server components keep the old value until the next navigation or
  `router.refresh()`. A link with `prefetch={true}` may have rendered with the old cookie.
- **Read the cookie in the page that uses it.** A page rendered at build time, or served from a cache,
  gives one visitor's values to everyone. A cached function cannot read cookies: pass the value as an
  argument.

---

Next: [Rendering without server components](ssr.md) · [All guides](README.md)
