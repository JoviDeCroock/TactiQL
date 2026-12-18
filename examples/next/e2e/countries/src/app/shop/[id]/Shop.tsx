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
