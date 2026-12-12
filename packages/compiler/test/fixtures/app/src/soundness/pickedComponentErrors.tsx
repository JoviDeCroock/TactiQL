import { startQuery } from '../graphql';
import { lazy } from './hooks';
import { DoneWidget, TextWidget } from './pickedWidgets';

// A computed key in a pattern picks what the key may name (was: TACTIQL1055 at the tag).
export function FromComputedPattern({ kind }: { kind: 'text' | 'done' }) {
  const { [kind]: Widget } = { text: TextWidget, done: DoneWidget };
  return startQuery().todos({ limit: 1 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

// What lazy() makes renders a component its loader finds when it runs.
const LazyDone = lazy(() => import('./pickedLazy').then((module) => ({ default: module.LazyWidget })));
export function FromLazy() {
  return startQuery().todos({ limit: 2 }).map((todo) => <LazyDone key={todo.id} todo={todo} />);
}
