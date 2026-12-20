import _ from 'lodash';
import fp from 'lodash/fp';
import { startQuery } from '../graphql';

// The fix of each TACTIQL1352 below hands the library a plain object that keeps the path the code names, where it is,
// and null where the data has null: { author: todo.author && { name: todo.author.name } } (QA20a).
export function FixGetPathConst() {
  const todo = startQuery().todo({ id: '1' })!;
  const path = ['author', 'name'] as const;
  return String(_.get(todo, path));
}

export function FixDefaultsDeepRead() {
  const todo = startQuery().todo({ id: '1' })!;
  return String(_.defaultsDeep({}, todo).author?.name);
}

export function FixFlatMapPath() {
  return _.flatMap(startQuery().todos({ limit: 2 }), 'author.name').join();
}

export function FixFpMapCurried() {
  return fp.map('author.name')(startQuery().todos({ limit: 2 })).join();
}

export function FixOmitByGet() {
  const todo = startQuery().todo({ id: '1' })!;
  return String(_.get(_.omitBy(todo, (_value, key) => key === 'done'), 'author.name'));
}

// Made of the data by another call: the plain object goes in where the data does.
export function FixFpOmitByGet() {
  const todo = startQuery().todo({ id: '1' })!;
  return String(fp.get('author.name', fp.omitBy((value) => typeof value === 'boolean', todo)));
}

export function FixFpHeldGet() {
  const name = fp.get('author.name');
  const todo = startQuery().todo({ id: '1' })!;
  return String(name(todo));
}
