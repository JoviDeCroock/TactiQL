import fp from 'lodash/fp';
import type { Todo } from '../graphql';

// A curried lodash/fp function made in one module and called with the data in another (lodashFpErrors.ts).
export const byDone = fp.sortBy<Todo>('done');
