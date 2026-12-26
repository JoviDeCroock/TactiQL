/**
 * The development warning of `connect(signal)`: a component that starts a query on a client
 * other than the signal's value, for the same endpoint (a `new Client()` left in a Provider
 * while live queries follow the signal), is told once, with both clients named. Two
 * `connect(signal)`s for two endpoints on purpose are not a mistake: no warning.
 */
import { Window } from 'happy-dom';
import { signal } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { connect } from '../src/signals.ts';
import { createServer, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const preact = await import('preact');

const definition: CompiledDefinition = {
  arity: 1,
  artifact: {
    kind: 'query',
    name: 'WarnTodosQuery',
    id: 'warn-todos',
    document: 'query WarnTodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos: { text: string }[] }).todos,
};

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
  vi.restoreAllMocks();
});

describe.each(['react', 'preact'] as const)('%s', (framework) => {
  const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
  const server = createServer(2);
  /** A client of an endpoint of its own per test: the signals of earlier tests hold none of them. */
  const clientOf = (url: string) =>
    new Client({ url, exchanges: [cacheExchange, fetchExchange], fetch: server.fetch, preferGetMethod: false });

  async function show(client: Client) {
    const bindings = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = framework === 'react' ? reactDOM.createRoot(container) : undefined;
    function List() {
      return jsx(
        'p',
        null,
        (bindings.startQuery(definition, 2) as { text: string }[]).map((todo) => todo.text).join(','),
      );
    }
    const tree = jsx(
      bindings.Provider,
      { value: client },
      jsx(
        framework === 'react' ? react.Suspense : (await import('preact/compat')).Suspense,
        { fallback: 'Loading' },
        jsx(List, null),
      ),
    );
    if (root) root.render(tree);
    else preact.render(tree, container);
    clear.push(() => {
      if (root) root.unmount();
      else preact.render(null, container);
      container.remove();
    });
    await until(() => expect(container.textContent).toBe('t1,t2'));
  }

  it("warns once when a component runs on a client of the signal's endpoint that is not its value", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const url = `http://localhost/${framework}/same`;
    const current = clientOf(url);
    const stray = clientOf(url);
    const session = signal<Client | null>(current);
    connect(session);
    clear.push(() => {
      session.value = null;
    });
    await show(stray);
    await show(stray);
    const warnings = warn.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.includes('connect(signal)'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      new RegExp(
        `WarnTodosQuery starts on client #\\d+ \\(${url}\\), and the signal given to connect\\(signal\\) holds client #\\d+ \\(${url}\\)`,
      ),
    );
  });

  it("does not warn for the signal's value, nor for a second endpoint on purpose", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const current = clientOf(`http://localhost/${framework}/users`);
    const session = signal<Client | null>(current);
    connect(session);
    await show(current);
    // Another endpoint, with a connect(signal) of its own: two sessions on purpose.
    const billing = clientOf(`http://localhost/${framework}/billing`);
    const other = signal<Client | null>(billing);
    connect(other);
    clear.push(() => {
      other.value = null;
    });
    await show(billing);
    // A client of an endpoint no signal holds.
    await show(clientOf(`http://localhost/${framework}/public`));
    // Signed out: no client to compare with.
    session.value = null;
    await show(clientOf(`http://localhost/${framework}/users`));
    expect(
      warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('connect(signal)')),
    ).toEqual([]);
  });
});
