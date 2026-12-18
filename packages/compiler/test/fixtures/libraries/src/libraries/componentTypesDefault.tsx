import type { FC } from 'react';
import type { Todo } from '../graphql';

// An `FC<P>` that is its module's default export.
const DefaultRow: FC<{ todo: Todo }> = ({ todo }) => <li>{todo.text}</li>;
export default DefaultRow;
