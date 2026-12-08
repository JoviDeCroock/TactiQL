/**
 * A server action that runs a mutation through `getApi()`: the fixture's mutation field is
 * a function, so the arguments the action sends are what it receives.
 */
import { expect, it, vi } from 'vitest';
import { toggleOnServer } from '../src/app/actions';
import { connect } from '../src/graphql';
import { mockClient } from '../src/graphql.testing';

const toggled: string[] = [];
const api = connect(mockClient({
  mutation: {
    toggleTodo: ({ id }) => {
      toggled.push(id);
      return { author: { id: 'u1' }, id, status: 'DONE', text: 'Write tests' };
    },
  },
}));
vi.mock('../src/api', () => ({ getApi: () => api }));
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ revalidatePath }));

it('toggles the todo it is given, revalidates its page, and returns what the tab applies', async () => {
  expect(await toggleOnServer('t1')).toEqual({ __typename: 'Todo', id: 't1', status: 'DONE' });
  expect(toggled).toEqual(['t1']);
  expect(revalidatePath).toHaveBeenCalledWith('/todos/t1');
});
