import type { Todo } from '../graphql';
import { Card, Shell } from './Card';

const plain = { text: 'Plain', comments: [] } as unknown as Todo;

// A plain object cannot answer the compiled read of `comments({ first: 2 })`.
export const rendered = [
  <Card todo={plain} />,
  <Shell todo={{ text: 'Nested', comments: [] } as unknown as Todo} />,
];
