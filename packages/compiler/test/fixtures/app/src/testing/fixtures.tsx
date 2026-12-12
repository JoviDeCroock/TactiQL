import { mock } from '@tactiql/runtime/testing';
import type { Todo } from '../graphql';
import { Card, Title } from './Card';

// Data made here selects nothing: what mock() returns, and plain objects for a component
// that reads no field with arguments.
const todo = mock<Todo>({ text: 'Write tests', comments: [{ body: 'Soon' }] });

export const rendered = [
  <Card todo={todo} />,
  <Card todo={mock<Todo>({ text: 'Inline', comments: () => [] })} />,
  <Title todo={{ text: 'Plain' } as Todo} />,
];
