import { Hydrate } from '@tactiql/runtime/react';
import { getApi, type Country } from '../api';
import { QueryBoundary } from '../graphql';
import { product } from '../queries';
import { Prices } from './Prices';

export const dynamic = 'force-dynamic';

const COUNTRIES: readonly Country[] = ['CA', 'US', 'MX'];

/**
 * The visitor's country (`?country=US`, Canada otherwise): the server component's request and
 * the browser's client both send it. The US price is a call with its own values.
 */
export default async function Home({ searchParams }: { searchParams: Promise<{ country?: string }> }) {
  const asked = (await searchParams).country as Country | undefined;
  const country = asked && COUNTRIES.includes(asked) ? asked : 'CA';
  const api = getApi(country);
  void api.preload(product, 'p1');
  void api.preload(product, 'p1', { directives: { inContext: { country: 'US' } } });
  const found = await api.fetch(product, 'p1');
  return (
    <main>
      <p id="server">{found?.price}</p>
      <Hydrate api={api} url="/graphql" directives={{ inContext: { country } }}>
        <QueryBoundary pending={<p id="pending">Loading…</p>} fallback={<p role="alert">Could not load this.</p>}>
          <Prices />
        </QueryBoundary>
      </Hydrate>
    </main>
  );
}
