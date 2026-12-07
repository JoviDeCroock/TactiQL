import { mock, mockLive } from '@nogql/runtime/testing';
import type { Todo } from './graphql';
import { current } from './queries';
// A test's fixture in the live query: mockLive() reads nothing of it, and the fixture selects nothing.
export const restore = mockLive(current, mock<Todo>({ text: 'x' }));
