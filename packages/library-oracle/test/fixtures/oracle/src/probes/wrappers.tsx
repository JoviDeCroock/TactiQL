import _ from 'lodash';
import { startQuery } from '../graphql';
export { __React, __ReactDOM } from './_rt';

// lodash's wrappers, `_(value)` and `chain(value)`, with methods the compiler does not follow: what they read is said
// (QA20a: was silent, and the cell rendered undefined). Not lodash-es's `chain`: bundled, its wrapper has no methods
// (they come with the package's default export), so it does not run; its declarations are compiled in the soundness
// project (lodashWrappers.ts).
export function WrappedGet() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <p>{String(_(todo).get('author.name'))}</p>;
}
export function ChainGet() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <p>{String(_.chain(todo).get('author.name').value())}</p>;
}
export function ChainGetTwice() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <p>{String(_.chain(todo).get('author').get('name').value())}</p>;
}
export function ChainPickGet() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <p>{String(_.chain(todo).pick(['author']).get('author.name').value())}</p>;
}
export function HeldChain() {
  const wrapped = _.chain(startQuery().todos({ limit: 2 }));
  return <p>{wrapped.map('text').value().join(', ')}</p>;
}
export function BoxedChain() {
  const state = { items: _.chain(startQuery().todos({ limit: 2 })) };
  return <p>{state.items.map('author.name').value().join(', ')}</p>;
}
