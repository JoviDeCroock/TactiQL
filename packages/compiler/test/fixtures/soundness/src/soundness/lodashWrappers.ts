import _ from 'lodash';
import { chain } from 'lodash-es';
import { startQuery } from '../graphql';

// Data handed whole to a call that gives back a wrapper of it (`_(todo)`, `_.chain(todo)`), whose methods the compiler
// does not all follow: TACTIQL1352 at the data. Was (QA20a, from the first lodash following on): no diagnostic, and the
// query left out what the wrapper's methods read. A chain whose every method is followed stays quiet (lodashForms.ts's
// Wrapped and Chained).

// A method typed by a type parameter of its own (`get<TPath extends string>(path: TPath)`): the path is not followed.
export function WrappedPath() {
  const todo = startQuery().todo({ id: '1' })!;
  return String(_(todo).get('author.name'));
}

export function ChainedPath() {
  const todo = startQuery().todo({ id: '1' })!;
  return String(_.chain(todo).get('author.name').value());
}

export function EsChainedPath() {
  const todo = startQuery().todo({ id: '1' })!;
  return String(chain(todo).get('author.name').value());
}

// A method of a wrapper of other data (the author's, from `.get('author')`): what it names is not the todo's.
export function ChainedTwice() {
  const todo = startQuery().todo({ id: '1' })!;
  return String(_.chain(todo).get('author').get('name').value());
}

// A method of a wrapper of a copy (`pick`), then a path.
export function ChainedPickPath() {
  const todo = startQuery().todo({ id: '1' })!;
  return String(_.chain(todo).pick(['author']).get('author.name').value());
}

// A wrapper kept in a name, or in an object: its methods are called where the compiler does not look.
export function HeldChain() {
  const wrapped = _.chain(startQuery().todos({ limit: 2 }));
  return wrapped.map('text').value().join(',');
}

export function BoxedChain() {
  const state = { items: _.chain(startQuery().todos({ limit: 2 })) };
  return state.items.map('author.name').value().join(',');
}
