/**
 * The fixture route of a component made with `next/dynamic` whose code loads with its query (under src/app/e2e, see
 * `../fixtures.ts`): it runs in the browser only, and says on the window that its module ran.
 */

/** In the text of the component's module alone: what chunks hold it. */
export const LAZY_MARKER = 'tactiql-e2e-lazy-notes';

export const LAZY_ROUTES: Record<string, string> = {
  'lazy/Notes.tsx': `import type { Todo } from '../../../graphql';

// A server that ran this module would fail.
document.documentElement.dataset.notes = 'ran';

export default function Notes({ todo }: { todo: Todo }) {
  return <i id="notes" title="${LAZY_MARKER}">by {todo.author.name}</i>;
}
`,
  'lazy/Shell.tsx': `'use client';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { QueryBoundary, startQuery } from '../../../graphql';

const Notes = dynamic(() => import('./Notes'), { ssr: false });

function Detail({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return <p id="lazy-detail">none</p>;
  return <p id="lazy-detail">{todo.text} <Notes todo={todo} /></p>;
}

export function Shell() {
  const [id, show] = useState('');
  return (
    <>
      <button id="lazy-none" onClick={() => show('no-such-todo')}>None</button>
      <button id="lazy-one" onClick={() => show('t2')}>One</button>
      {id && <QueryBoundary pending={<p>Loading</p>} fallback={(error) => <p>{error.message}</p>}><Detail id={id} /></QueryBoundary>}
    </>
  );
}
`,
  'lazy/page.tsx': `import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { Shell } from './Shell';

export const dynamic = 'force-dynamic';

export default function LazyPage() {
  return <Hydrate api={getApi()} url="/graphql"><Shell /></Hydrate>;
}
`,
};
