/**
 * What a subscription's event writes of an object without key fields that another screen shows (a place, a price): the
 * event brings all of it that screen reads, and it changes with the rest of the object, though the code that listens
 * reads none of it. Nothing is asked. Compiled, on the fixture client; what the compiler selects is held by
 * `packages/compiler/test/event-values.test.ts`.
 */
import { rmSync } from 'node:fs';
import { Window } from 'happy-dom';
import { afterAll, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { SchemaModel, schemaTable } from '../../compiler/src/index.ts';
import type { SchemaTable } from '../src/mock-client.ts';
import { mockClientOf, requestLog } from '../src/testing.ts';
import { until } from './scenarios.ts';
import { build, scratch, viewOf } from './compiled-project.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = `
type Query { todo(id: ID!): Todo }
type Todo { id: ID! text: String! place: Place! home: Place }
type Place { x: Int! y: Int! city: City! }
type City { name: String! code: String! }
type Subscription { todoMoved: Todo }
`;

const app = `import { startQuery, startSubscription, type Todo } from './graphql';

function Where({ todo }: { todo: Todo }) {
  return <i>{todo.place.y} {todo.place.city.name}</i>;
}

function Listen() {
  return <b>{startSubscription().todoMoved()?.text ?? 'none'}</b>;
}

export function Page() {
  const todo = startQuery().todo({ id: '1' });
  if (!todo) return null;
  return <p>{todo.text} {todo.place.x} <Where todo={todo} /> home {todo.home?.x ?? 'none'} last <Listen /></p>;
}
`;

const todo = (text: string, x: number, home: { x: number } | null) => {
  const place = { x, y: x + 1, city: { name: `city ${x}`, code: 'c' } };
  return { id: '1', text, place, home: home && { ...place, ...home } };
};

it(
  'writes the object with the rest of what the event changes, where another query reads it',
  async () => {
    const built = await build('event-values', 'preact', sdl, { 'App.tsx': app }, 'App.tsx');
    let push: ((value: object) => void) | undefined;
    const client = mockClientOf(schemaTable(SchemaModel.fromSDL(sdl)) as SchemaTable, {
      query: { todo: () => todo('old', 1, null) },
      subscription: {
        async *todoMoved() {
          for (;;) yield await new Promise<object>((resolve) => (push = resolve));
        },
      },
    });
    const log = requestLog(client);
    const view = await viewOf('preact', window as never);
    const { Provider, QueryBoundary } = view.bindings;
    view.render(
      view.h(
        Provider,
        { value: client },
        view.h(QueryBoundary, { pending: 'loading' }, view.h(built.exports.Page, {})),
      ),
    );
    try {
      await until(() => expect([view.text(), !!push]).toEqual(['old 1 2 city 1 home none last none', true]));
      const asked = log.entries.length;
      push!(todo('new', 5, { x: 7 }));
      await until(() => expect(view.text()).toBe('new 5 6 city 5 home 7 last new'));
      push!(todo('newer', 8, null));
      await until(() => expect(view.text()).toBe('newer 8 9 city 8 home none last newer'));
      expect(log.entries.length).toBe(asked);
    } finally {
      view.unmount();
    }
  },
  compileLimit(6),
);
