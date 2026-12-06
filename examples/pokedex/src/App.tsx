import { Suspense, useDeferredValue, useState } from 'react';
import { PokemonDetails } from './PokemonDetails';
import { PokemonGrid } from './PokemonGrid';
import { Team } from './Team';
import { TypeFilter } from './TypeFilter';

const TEAM_SIZE = 6;

export function App() {
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [open, setOpen] = useState<number>();
  const [team, setTeam] = useState<number[]>([]);
  // What is on screen stays until the data for the new values is in.
  const shown = { search: useDeferredValue(search), type: useDeferredValue(type), team: useDeferredValue(team) };

  const toggleTeam = (id: number) =>
    setTeam(team.includes(id) ? team.filter((member) => member !== id) : [...team, id].slice(-TEAM_SIZE));

  return (
    <main>
      <h1>Pokédex</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(String(new FormData(event.currentTarget).get('search') ?? '').trim());
        }}
      >
        <input name="search" placeholder="Search by name" /> <button>Search</button>{' '}
        <Suspense fallback="Loading types…">
          <TypeFilter selected={type} onPick={setType} />
        </Suspense>
      </form>
      <aside>
        <h2>
          Team ({team.length}/{TEAM_SIZE})
        </h2>
        {shown.team.length > 0 && (
          <Suspense fallback={<p>Loading the team…</p>}>
            <Team ids={shown.team} onOpen={setOpen} onToggle={toggleTeam} />
          </Suspense>
        )}
        {open !== undefined && (
          <Suspense fallback={<p>Loading #{open}…</p>}>
            <PokemonDetails id={open} onOpen={setOpen} />
          </Suspense>
        )}
      </aside>
      <Suspense fallback={<p>Loading Pokémon…</p>}>
        <PokemonGrid search={shown.search} type={shown.type} team={team} onOpen={setOpen} onToggleTeam={toggleTeam} />
      </Suspense>
    </main>
  );
}
