import type { CellContext } from '@tanstack/react-table';
import type { CellParams } from 'class-grid';
import type { Todo } from '../graphql';

// Renderers of another module, given to a grid in classGridErrors.tsx: what they read of a row is not followed here.
export function OtherCell(props: CellParams<Todo>) {
  return <b>{props.data?.text}</b>;
}
export const OtherArrow = (props: CellParams<Todo>) => <b>{String(props.data?.done)}</b>;
export function otherText(info: CellContext<Todo, unknown>) {
  return info.row.original.text;
}
