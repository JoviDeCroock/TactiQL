import { startQuery } from '../graphql';

// TACTIQL1343's threshold on a read written in place: a key that can name five scalar fields is a column's own union, six is said.
export function FiveScalars({ k }: { k: 'id' | 'text' | 'done' | 'summary' | 'priority' }) {
  const todo = startQuery().todo;
  return <td>{String(todo[k])}</td>;
}

export function SixScalars({ k }: { k: 'id' | 'text' | 'done' | 'summary' | 'priority' | 'status' }) {
  const todo = startQuery().todo;
  return <td>{String(todo[k])}</td>;
}

export function SixDestructured({ k }: { k: 'id' | 'text' | 'done' | 'summary' | 'priority' | 'status' }) {
  const { [k]: value } = startQuery().todo;
  return <td>{String(value)}</td>;
}
