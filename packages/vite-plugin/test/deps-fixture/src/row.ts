import type { Todo } from './graphql';

/** What a row of the list shows of a todo. */
export type Row = Pick<Todo, 'id' | 'text'>;
