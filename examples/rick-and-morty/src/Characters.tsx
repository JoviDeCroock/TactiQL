import { Suspense } from 'preact/compat';
import { CharacterList } from './CharacterList';
import { filters } from './state';

const STATUSES = ['', 'Alive', 'Dead', 'unknown'];

/** The filters, held in signals, and the list they drive. Text filters apply on Enter or blur: one request, not one per key. */
export function Characters() {
  const { name, status, species } = filters;
  return (
    <>
      <form onSubmit={(event) => event.preventDefault()}>
        <input placeholder="Name" value={name} onChange={(event) => (name.value = event.currentTarget.value)} />
        <select value={status} onChange={(event) => (status.value = event.currentTarget.value)}>
          {STATUSES.map((value) => (
            <option key={value} value={value}>
              {value || 'Any status'}
            </option>
          ))}
        </select>
        <input placeholder="Species" value={species} onChange={(event) => (species.value = event.currentTarget.value)} />
      </form>
      <Suspense fallback={<p>Loading characters…</p>}>
        <CharacterList filter={{ name: name.value, status: status.value, species: species.value }} />
      </Suspense>
    </>
  );
}
