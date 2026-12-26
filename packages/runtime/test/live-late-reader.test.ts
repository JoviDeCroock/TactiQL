/**
 * The compiler puts a later reader's field argument in the first request of a live query, follows its signal while that reader is not mounted, and the reader mounts without another request.
 */
import { effect, type Signal } from '@preact/signals-core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { cleanUp, project } from './live-build.ts';
import { until } from './scenarios.ts';

const files = {
  'queries.ts': `
import { signal } from '@preact/signals-core';
import { client } from './client';
import { connect, defineQuery } from './graphql';

export const size = signal(1);
export const todo = defineQuery((query, id: string) => query.todo({ id }));
export const selected = connect(client).live(todo, '1');
`,
  'early.ts': `
import { selected } from './queries';

export const title = () => selected.data.value?.text;
`,
  'late.ts': `
import { selected, size } from './queries';

export const comments = () => selected.data.value?.comments({ first: size.value })?.map((row) => row.body);
`,
};

it.each([
  ['document cache', (): undefined => undefined],
  ['Graphcache', () => graphcache()],
] as const)(
  'starts following a later reader field argument before that reader mounts (%s)',
  async (_name, cache) => {
    const fixture = await project('late-reader', 'typescript', files);
    try {
      expect(fixture.diagnostics).toEqual([]);
      const built = fixture.build({ verify: true, exchange: cache() });
      const module = await built.load<{
        size: Signal<number>;
        selected: { loading: Signal<boolean>; dispose(): void };
      }>('queries.ts');
      const early = await built.load<{ title(): string | undefined }>('early.ts');
      const stop = effect(() => void early.title());
      try {
        await until(() => expect(early.title()).toBe('todo 1'));
        expect(fixture.sent).toHaveLength(1);
        module.size.value = 3;
        await until(() => expect(fixture.sent).toHaveLength(2));
        await until(() => expect(module.selected.loading.peek()).toBe(false));

        const late = await built.load<{ comments(): string[] | undefined }>('late.ts');
        const observed: (string[] | undefined)[] = [];
        const stopLate = effect(() => void observed.push(late.comments()));
        try {
          expect(observed).toEqual([['comment 0', 'comment 1', 'comment 2']]);
          expect(fixture.sent).toHaveLength(2);
        } finally {
          stopLate();
        }
      } finally {
        stop();
        module.selected.dispose();
      }
    } finally {
      fixture.close();
      cleanUp();
    }
  },
  compileLimit(5),
);
