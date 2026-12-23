import _, { conforms, filter, flow, iteratee, matches, matchesProperty, negate, orderBy, overEvery, overSome, partial, property, sortBy } from 'lodash';
import { matches as matchesEs } from 'lodash-es';
import fp from 'lodash/fp';
import { startQuery, type Todo } from '../graphql';

// A function lodash makes from a path or a pattern, handed where the data meets it: what it reads is in its arguments,
// which its type does not say, so the compiler cannot select it (TACTIQL1055), wherever the function is held. Each was
// silent but the one handed to a component of the project (MadeAsProp).
const moduleDone = matchesProperty('done', true);
const moduleName = property<Todo, string>('author.name');

export function MadeHeld() {
  const done = matchesProperty('done', true);
  return startQuery().todos({ limit: 2 }).filter(done).length;
}

export function MadePattern() {
  const done = matches({ done: true });
  return startQuery().todos({ limit: 2 }).filter(done).length;
}

export function MadeCast() {
  const text = property('text');
  return startQuery().todos({ limit: 2 }).map(text as (todo: Todo) => string).join();
}

export function MadeInModule() {
  return startQuery().todos({ limit: 2 }).filter(moduleDone).length;
}

export function MadeTypedInModule() {
  return startQuery().todos({ limit: 2 }).map(moduleName).join();
}

export function MadeIteratee() {
  const text = iteratee('text');
  return startQuery().todos({ limit: 2 }).map(text).join();
}

export function MadeFlow() {
  const length = flow(property<Todo, string>('text'), (text: string) => text.length);
  return startQuery().todos({ limit: 2 }).map(length).join();
}

export function MadeConforms() {
  const done = conforms({ done: (value: boolean) => value });
  return startQuery().todos({ limit: 2 }).filter(done).length;
}

export function MadeOverSome() {
  const either = overSome([matches({ done: true }), matchesProperty('author.name', 'x')]);
  return startQuery().todos({ limit: 2 }).filter(either).length;
}

export function MadeNegated() {
  const open = negate(matches({ done: true }));
  return startQuery().todos({ limit: 2 }).filter(open).length;
}

export function MadeWrapped() {
  const done = _.matchesProperty('done', true);
  return _.filter(startQuery().todos({ limit: 2 }), done).length;
}

export function MadeEs() {
  const done = matchesEs({ done: true });
  return filter(startQuery().todos({ limit: 2 }), done).length;
}

export function MadeFp() {
  const done = fp.matches({ done: true });
  return fp.filter(done)(startQuery().todos({ limit: 2 })).length;
}

export function MadeFpInPlace() {
  return fp.filter(fp.matches({ done: true }))(startQuery().todos({ limit: 2 })).length;
}

export function MadePartial() {
  const label = partial((prefix: string, todo: Todo) => prefix + todo.text, '> ');
  return startQuery().todos({ limit: 2 }).map(label).join();
}

export function MadeOverEvery() {
  const all = overEvery([property('done')]);
  return startQuery().todos({ limit: 2 }).filter(all).length;
}

export function MadeOrderedBy() {
  return orderBy(startQuery().todos({ limit: 2 }), [property('text')]).length;
}

export function MadeSortedByList() {
  const by = [property('text')];
  return sortBy(startQuery().todos({ limit: 2 }), by).length;
}

function MadeRows({ pick, todos }: { pick: (todo: Todo) => boolean; todos: readonly Todo[] }) {
  return <>{todos.filter(pick).length}</>;
}

export function MadeAsProp() {
  const done = matchesProperty('done', true);
  return <MadeRows todos={startQuery().todos({ limit: 2 })} pick={done} />;
}
