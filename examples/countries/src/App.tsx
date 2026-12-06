import { Suspense, useDeferredValue, useState } from 'react';
import { CountryDetails } from './CountryDetails';
import { CountryRow } from './CountryRow';
import { startQuery } from './graphql';
import { useCountries } from './useCountries';

/** The API matches names with a case-sensitive regex: "bel" becomes "^Bel". */
const namePattern = (search: string) => (search ? `^${search[0]!.toUpperCase()}${search.slice(1).replace(/[^\p{L} -]/gu, '')}` : '');

function Continents({ selected, onPick }: { selected: string; onPick: (code: string) => void }) {
  const continents = startQuery().continents();
  return (
    <nav>
      {continents.map((continent) => (
        <button key={continent.code} disabled={continent.code === selected} onClick={() => onPick(continent.code)}>
          {continent.name}
        </button>
      ))}
    </nav>
  );
}

function Countries({ continent, search, onSelect }: { continent: string; search: string; onSelect: (code: string) => void }) {
  const countries = useCountries(continent, namePattern(search));
  if (countries.length === 0) return <p>No country starts with “{search}”.</p>;
  return <ul>{countries.map((country) => <CountryRow key={country.code} country={country} onSelect={onSelect} />)}</ul>;
}

export function App() {
  const [continent, setContinent] = useState('EU');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string>();
  // The list stays on screen while the next continent or search loads.
  const deferredContinent = useDeferredValue(continent);
  const deferredSearch = useDeferredValue(search);
  return (
    <main>
      <h1>Countries</h1>
      <Suspense fallback={<p>Loading…</p>}>
        <Continents selected={continent} onPick={setContinent} />
      </Suspense>
      <input placeholder="Search by name" value={search} onChange={(event) => setSearch(event.target.value)} />
      <div style={{ display: 'flex', gap: '2rem' }}>
        <Suspense fallback={<p>Loading…</p>}>
          <Countries continent={deferredContinent} search={deferredSearch} onSelect={setSelected} />
        </Suspense>
        {selected && (
          <Suspense fallback={<p>Loading {selected}…</p>}>
            <CountryDetails code={selected} />
          </Suspense>
        )}
      </div>
    </main>
  );
}
