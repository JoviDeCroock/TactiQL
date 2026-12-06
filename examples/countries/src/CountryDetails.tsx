import { startQuery } from './graphql';

/** One country by its code: its own query, so the list does not fetch details for every row. */
export function CountryDetails({ code }: { code: string }) {
  const country = startQuery().country({ code });
  if (!country) return <p>No country {code}.</p>;
  return (
    <section>
      <h2>
        {country.emoji} {country.name()} <small>({country.native})</small>
      </h2>
      <dl>
        <dt>Capital</dt>
        <dd>{country.capital ?? '—'}</dd>
        <dt>Currencies</dt>
        <dd>{country.currencies.join(', ') || '—'}</dd>
        <dt>Languages</dt>
        <dd>{country.languages.map((language) => language.name).join(', ') || '—'}</dd>
        <dt>Calling code</dt>
        <dd>+{country.phone}</dd>
      </dl>
    </section>
  );
}
