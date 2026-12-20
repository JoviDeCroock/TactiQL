// The app's own declaration file (pickedPropsInTypes.tsx): a props type with some of a schema type's fields.
import type { Todo } from '../graphql';

export interface DeclaredProps {
  todo: Pick<Todo, 'text' | 'author'>;
}
