// A workspace package of the app's, linked into node_modules and read through its built declarations: its props type
// names the app's generated Todo (pickedPropsInTypes.tsx).
import type { Todo } from '../../../src/graphql';

export interface TodoCardProps {
  todo: Pick<Todo, 'text' | 'author'>;
}
