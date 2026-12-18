import { deepEqual, deepStrictEqual } from 'assert';
import { deepStrictEqual as strictDeepEqual } from 'assert/strict';
import { assert as chaiAssert, expect as chaiExpect } from 'chai';
import { expect as jestExpect } from 'expect';
import { jestExpect as coreExpect } from '@jest/expect';
import { expect as globalsExpect } from '@jest/globals';
import { expect as typesExpect } from 'jest';
import { deepStrictEqual as nodeDeepStrictEqual } from 'node:assert';
import { deepStrictEqual as nodeStrictDeepEqual } from 'node:assert/strict';
import { keepAny, record } from 'snapshot-kit';
import { expect as vitestExpect } from 'vitest';
import { expect as viExpect } from '@vitest/expect';
import { startQuery } from '../graphql';

// Quiet: a test's assertion compares what it is given and asks for nothing more; a field missing there fails the test,
// not the app. One line for each entry point of `ASSERTION_PACKAGES`.
export function Asserted() {
  const todo = startQuery().todos()[0]!;
  vitestExpect(todo).toEqual({ text: 'a' });
  viExpect(todo).toEqual({ text: 'a' });
  jestExpect(todo).toEqual({ text: 'a' });
  coreExpect(todo).toEqual({ text: 'a' });
  globalsExpect(todo).toEqual({ text: 'a' });
  typesExpect(todo).toEqual({ text: 'a' });
  chaiExpect(todo).equal({ text: 'a' });
  chaiAssert.deepEqual(todo, todo);
  deepStrictEqual({ text: 'a' }, todo);
  strictDeepEqual({ text: 'a' }, todo);
  nodeDeepStrictEqual({ text: 'a' }, todo);
  nodeStrictDeepEqual({ text: 'a' }, todo);
  return <p>{todo.text}</p>;
}
// Quiet: node's `deepEqual(actual: unknown, ...)`, as chai's `expect(val: any)` above: typed so that it may read any field,
// but an assertion that compares the whole value fails out loud on a field the fetched value lacks.
export function Unknown() {
  const todo = startQuery().todos()[0]!;
  deepEqual(todo, { text: 'a' });
  return <p>{todo.text}</p>;
}
// Said: the same shape from a package that is not an assertion keeps the data where it may read any field.
export function Recorded() {
  const todo = startQuery().todos()[0]!;
  record(todo).save();
  return <p>{todo.text}</p>;
}
// Said: data handed to another package's parameter typed any.
export function KeptAny() {
  const todo = startQuery().todos()[0]!;
  keepAny(todo);
  return <p>{todo.text}</p>;
}
