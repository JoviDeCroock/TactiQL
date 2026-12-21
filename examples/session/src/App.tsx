import { Provider } from '@tactiql/runtime/preact';
import { Suspense } from 'preact/compat';
import { Notes } from './Notes';
import { login, me, token } from './session';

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

/** A new client and a fresh form on every sign-in. */
export function App() {
  const current = login.value;
  return (
    <>
      <Header />
      {current ? (
        <Provider key={current.key} value={current.client}>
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
