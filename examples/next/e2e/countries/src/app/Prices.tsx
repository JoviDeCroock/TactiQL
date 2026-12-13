'use client';
import { useState } from 'react';
import { useClient } from 'urql';
import { connect, startQuery } from '../graphql';
import { product } from '../queries';

/**
 * The product in the visitor's country, and in the US whatever the visitor's (a call with its
 * own values). Next asks for the next product; Mexico changes this browser's country.
 */
export function Prices() {
  const api = connect(useClient());
  const [shown, setShown] = useState(1);
  const here = startQuery(product, `p${shown}`);
  const us = startQuery(product, 'p1', { directives: { inContext: { country: 'US' } } });
  return (
    <section>
      <p id="price">{here?.price}</p>
      <p id="us">{us?.price}</p>
      <button id="next" onClick={() => setShown(shown + 1)}>Next</button>
      <button id="mx" onClick={() => api.setDirectives({ inContext: { country: 'MX' } })}>Mexico</button>
    </section>
  );
}
