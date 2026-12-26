/**
 * `<Later>` on the fixture client (`mockClient`): a part whose fields are promises comes once they
 * settle, `{ defer: false }` never splits, a field that throws fails its part, and a part's retry is
 * answered from the query's fixture. Run by `suite.ts`.
 */
import { describe, expect, it } from 'vitest';
import { SchemaModel, schemaTable } from '../../../compiler/src/index.ts';
import type { SchemaTable } from '../../src/mock-client.ts';
import { mockClientOf, requestLog } from '../../src/testing.ts';
import { gate, sdl } from '../incremental.ts';
import { todoPageAlone } from '../later.ts';
import { until } from '../scenarios.ts';
import type { LaterSuite } from './suite.ts';

export function mockClientParts(suite: LaterSuite): void {
  const { view, renders, reset, page, click } = suite;
  describe('the fixture client (mockClient)', () => {
    const table = schemaTable(SchemaModel.fromSDL(sdl)) as SchemaTable;
    const fixture = (comments: () => unknown) => ({
      query: {
        viewer: { id: 'u1', name: 'me' },
        todo: ({ id }: { id: string }) => ({ id, text: 'first', note: null, comments }),
      },
    });

    it('no new syntax: a part whose fields are promises comes once they settle, after the rest', async () => {
      reset();
      const comments = gate<{ id: string; body: string }[]>();
      const client = mockClientOf(
        table,
        fixture(() => comments.promise),
      );
      const log = requestLog(client);
      view.render(page(client));
      await until(() => expect(view.text()).toBe('first;viewer me;Loading comments…'));
      comments.release([{ id: 'c1', body: 'hello' }]);
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(log.sent).toEqual(['query TodoPageQuery (mount)']);
      log.stop();
    });

    it('{ defer: false } never splits: the page shows when every field settled, <Later> never pending', async () => {
      reset();
      const comments = gate<{ id: string; body: string }[]>();
      view.render(
        page(
          mockClientOf(
            table,
            fixture(() => comments.promise),
            { defer: false },
          ),
        ),
      );
      await until(() => expect(view.text()).toBe('loading page'));
      comments.release([{ id: 'c1', body: 'hello' }]);
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(renders.pending).toBe(0);
    });

    it('a field that throws fails its part: its <Later> shows the fallback with the error, the rest stays', async () => {
      reset();
      view.render(
        page(
          mockClientOf(
            table,
            fixture(() => {
              throw new Error('no comments today');
            }),
          ),
        ),
      );
      await until(() =>
        expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: no comments today'),
      );
    });

    it("a part's retry asked alone is answered from the query's fixture: no fixture of the field it is asked by", async () => {
      reset();
      let fail = true;
      const client = mockClientOf(table, {
        query: {
          viewer: { id: 'u1', name: 'me' },
          // Only the query's own field: the retry's `todo(id:)` is answered as the query reaches the part's object.
          todo: ({ id }: { id: string }) => ({
            id,
            text: 'first',
            note: null,
            comments: () => {
              if (fail) throw new Error('no comments today');
              return [{ id: 'c1', body: 'hello' }];
            },
          }),
        },
      });
      const log = requestLog(client);
      view.render(page(client, 't1', { artifact: todoPageAlone }));
      await until(() =>
        expect(view.text()).toBe('first;viewer me;failed: TodoPageQuery failed at todo.comments: no comments today'),
      );
      fail = false;
      click();
      await until(() => expect(view.text()).toBe('first;viewer me;hello'));
      expect(log.sent).toEqual([
        'query TodoPageQuery (mount)',
        'query TodoPage_Comments_retry (part: TodoPage_Comments)',
      ]);
      log.stop();
    });
  });
}
