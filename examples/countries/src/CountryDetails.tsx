import { startQuery } from './graphql';

/**
 * One country by its code: its own query, so the list does not fetch details for every row.
 * With no country picked the query is not sent: its only root field is under the condition,
 * so nothing is asked for and nothing suspends, and the pane says so.
 */
export function CountryDetails({ code }: { code: string | undefined }) {
  const query = startQuery();
  const country = code ? query.country({ code }) : null;
  if (!code) return <p>Pick a country.</p>;
  if (!country) return <p>No country {code}.</p>;
  return (
    <section>
      <h2>
        {country.emoji} {country.name} <small>({country.native})</small>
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
