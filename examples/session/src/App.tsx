import { Provider } from '@tactiql/runtime/preact';
import { Suspense } from 'preact/compat';
import { Notes } from './Notes';
import { me, session, token } from './session';

function Header() {
  const name = me.data.value?.name;
  return (
    <header>
      <p>{name ? `Signed in as ${name}` : me.loading.value ? 'Signing in…' : 'Signed out'}</p>
      <button onClick={() => (token.value = 'alice-token')}>Alice</button>{' '}
      <button onClick={() => (token.value = 'bob-token')}>Bob</button>{' '}
      <button onClick={() => (token.value = null)}>Sign out</button>
    </header>
  );
}

/** Components run on the session's client: the Provider gets the signal's value. */
export function App() {
  const client = session.value;
  return (
    <>
      <Header />
      {client ? (
        <Provider value={client}>
          <Suspense fallback={<p>Loading…</p>}>
            <Notes />
          </Suspense>
        </Provider>
      ) : (
        <p>Signed out</p>
      )}
    </>
  );
}
