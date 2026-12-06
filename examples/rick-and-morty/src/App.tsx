import { Suspense } from 'preact/compat';
import { CharacterPage } from './CharacterPage';
import { Characters } from './Characters';
import { EpisodePage } from './EpisodePage';
import { LocationPage } from './LocationPage';
import { route } from './state';

function Page() {
  const current = route.value;
  switch (current.page) {
    case 'character':
      return <CharacterPage id={current.id} />;
    case 'episode':
      return <EpisodePage id={current.id} />;
    case 'location':
      return <LocationPage id={current.id} />;
    default:
      return <Characters />;
  }
}

export function App() {
  return (
    <main>
      <h1>
        <a href="#/">Rick and Morty</a>
      </h1>
      <Suspense fallback={<p>Loading…</p>}>
        <Page />
      </Suspense>
    </main>
  );
}
