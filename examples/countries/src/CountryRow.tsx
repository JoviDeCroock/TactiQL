import type { Country } from './graphql';

/** A fragment component: it reads two fields, and every list that renders it fetches them. */
export function CountryRow({ country, onSelect }: { country: Country; onSelect: (code: string) => void }) {
  return (
    <li>
      <button onClick={() => onSelect(country.code)}>
        {country.emoji} {country.name()}
      </button>
    </li>
  );
}
