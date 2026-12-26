/**
 * `mockLive()` undoes itself after the test that called it, whether the test runner's hooks
 * are globals (`globals: true`, `live-mock-cleanup-globals.test.ts`) or imported
 * (`live-mock-cleanup.test.ts`): the next test sees what the client answers.
 */
import { effect } from '@preact/signals-core';
import { afterAll, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { connect } from '../src/signals.ts';
import type * as Testing from '../src/testing.ts';
import { until } from './scenarios.ts';

const greeting: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    id: 'greeting',
    name: 'GreetingQuery',
    document: 'query GreetingQuery { greeting }',
    typenames: [],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { greeting: string }).greeting,
};

export function mockLiveCleanup(testing: typeof Testing): void {
  const table = { roots: { query: 'Query' }, types: { Query: { greeting: 'String!' } }, possibleTypes: {} };
  const live = connect(testing.mockClientOf(table, { query: { greeting: 'from the fixture' } })).live(greeting);
  afterAll(() => live.dispose());

  it('mocks a live query in a test', () => {
    testing.mockLive(live, 'mocked');
    expect(live.data.value).toBe('mocked');
  });

  it('shows what the client answers in the next test', async () => {
    let shown: unknown;
    const stop = effect(() => void (shown = live.data.value));
    try {
      await until(() => expect(shown).toBe('from the fixture'));
    } finally {
      stop();
    }
  });
}
