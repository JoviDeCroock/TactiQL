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
