/** What a live query's next request says changed (`changedNames`): the variables urql's request key tells apart. */
import { expect, it } from 'vitest';
import { changedNames } from '../src/signals/live.ts';

it('names no input object whose fields only came in another order', () => {
  expect(changedNames({ filter: { a: 1, b: 2 }, page: 1 }, { filter: { b: 2, a: 1 }, page: 2 })).toEqual(['page']);
  expect(changedNames({ filter: { a: 1 } }, { filter: { a: 2 }, page: undefined })).toEqual(['filter']);
});
